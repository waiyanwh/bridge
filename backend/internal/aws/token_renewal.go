package aws

import (
	"context"
	"errors"
	"fmt"
	"log"
	"sync"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc/types"
	"github.com/waiyan/bridge/internal/filelock"
)

// An access token lives much shorter than the IAM Identity Center session it
// belongs to. The refresh token that comes with it is good for the whole
// session, so Bridge renews an access token when somebody needs it and it is
// about to expire. Nothing has to run in the background for that: a sign-in
// that nobody used for hours is renewed by the next call.
//
// AWS does not say when the session itself ends: CreateToken returns the
// lifetime of the access token only. Bridge finds out when a renewal is refused.

const (
	// RefreshGrantType is the grant type that exchanges a refresh token.
	RefreshGrantType = "refresh_token"

	// accessTokenRenewWindow is how close to expiry an access token is renewed.
	accessTokenRenewWindow = 5 * time.Minute

	// accessTokenRenewTimeout bounds one renewal, the SDK's retries included.
	accessTokenRenewTimeout = 15 * time.Second
)

var (
	// ErrSignInRequired is returned when the sign-in has ended and cannot be
	// renewed. Only a new sign-in helps.
	ErrSignInRequired = errors.New("token expired, please login again")

	// ErrRenewalFailed is wrapped by the error for a renewal that did not work
	// this time. The sign-in is kept and the next call tries again.
	ErrRenewalFailed = errors.New("the AWS sign-in could not be renewed just now")
)

// renewalError is an ErrRenewalFailed. Its text is built from the kind of the
// cause only, never from the text of an SDK error, which is not under Bridge's
// control and must not carry a credential to the browser or the log.
type renewalError struct {
	reason string
	cause  error
}

func (e *renewalError) Error() string {
	return fmt.Sprintf("%v: %s Try again in a moment.", ErrRenewalFailed, e.reason)
}

func (e *renewalError) Unwrap() []error { return []error{ErrRenewalFailed, e.cause} }

func newRenewalError(cause error) error {
	var slowDown *types.SlowDownException
	var apiErr interface{ ErrorCode() string }
	var locked *renewalLockError
	reason := "AWS could not be reached."
	switch {
	case errors.As(cause, &locked) && errors.Is(cause, filelock.ErrHeld):
		reason = "Another Bridge process is renewing it."
	case errors.As(cause, &locked):
		reason = "Bridge could not write to its storage directory."
	case errors.As(cause, &slowDown):
		reason = "AWS is limiting requests at the moment."
	case errors.As(cause, &apiErr):
		reason = fmt.Sprintf("AWS answered with an error (%s).", apiErr.ErrorCode())
	case errors.Is(cause, context.Canceled):
		reason = "The request was cancelled."
	case errors.Is(cause, context.DeadlineExceeded):
		reason = "AWS did not answer in time."
	}
	return &renewalError{reason: reason, cause: cause}
}

// isSessionEnded reports whether AWS refused the refresh token or the client it
// was issued to. Every other error may be gone at the next attempt.
func isSessionEnded(err error) bool {
	var invalidGrant *types.InvalidGrantException
	var expiredToken *types.ExpiredTokenException
	var invalidClient *types.InvalidClientException
	var unauthorizedClient *types.UnauthorizedClientException
	return errors.As(err, &invalidGrant) || errors.As(err, &expiredToken) ||
		errors.As(err, &invalidClient) || errors.As(err, &unauthorizedClient)
}

// hasRefreshData reports whether the token was stored with everything a renewal
// needs. Tokens stored by earlier versions of Bridge were not.
func (t *TokenResult) hasRefreshData() bool {
	return t.RefreshToken != "" && t.ClientId != "" && t.ClientSecret != ""
}

// renewable reports whether a renewal can be attempted. Without a known expiry
// of the client registration AWS decides whether it is still good.
func (t *TokenResult) renewable(now time.Time) bool {
	return !t.Ended && t.hasRefreshData() && (t.ClientExpiresAt.IsZero() || now.Before(t.ClientExpiresAt))
}

// usable reports whether the access token itself still works.
func (t *TokenResult) usable(now time.Time) bool {
	return !t.Ended && now.Before(t.ExpiresAt)
}

// withoutRenewal decides about a token that needs no renewal or cannot have
// one. decided is false when a renewal has to be attempted.
func (t *TokenResult) withoutRenewal(now time.Time) (token *TokenResult, err error, decided bool) {
	switch {
	case t.usable(now.Add(accessTokenRenewWindow)):
		return t, nil, true
	case t.renewable(now):
		return nil, nil, false
	case t.usable(now):
		return t, nil, true
	}
	return nil, ErrSignInRequired, true
}

// validToken returns a token for startUrl whose access token works, renewing it
// first when necessary. Everything that calls AWS with the access token gets it
// here.
//
// The error is ErrSignInRequired when the sign-in has ended, and wraps
// ErrRenewalFailed when it could not be renewed just now.
func (c *SSOClient) validToken(ctx context.Context, startUrl string) (*TokenResult, error) {
	stored, err := c.storedToken(startUrl)
	if err != nil {
		return nil, err
	}
	if token, err, decided := stored.withoutRenewal(time.Now()); decided {
		return token, err
	}

	renewed, err := c.renewToken(ctx, startUrl)
	if errors.Is(err, ErrRenewalFailed) && stored.usable(time.Now()) {
		log.Printf("Warning: %v The current access token is used until it expires.", err)
		return stored, nil
	}
	return renewed, err
}

func (c *SSOClient) storedToken(startUrl string) (*TokenResult, error) {
	token, err := c.storage.GetToken(startUrl)
	if err != nil {
		return nil, fmt.Errorf("no valid token found: %w (please login first)", err)
	}
	return token, nil
}

// renewal is a renewal in progress. token and err are set before done closes.
type renewal struct {
	done  chan struct{}
	token *TokenResult
	err   error
}

// renewals holds the renewals in progress by token file. It is shared by the
// whole process, like storageMu: the handlers and the client manager each have
// their own SSOClient, and AWS may accept a refresh token only once.
var renewals = struct {
	sync.Mutex
	running map[string]*renewal
}{running: map[string]*renewal{}}

// renewToken renews the token of startUrl, or waits for the renewal that is
// already running.
//
// The renewal has its own time limit and does not end with the request that
// started it. Others may be waiting for it, and AWS may already have replaced
// the refresh token: giving up on the answer would lose the new one.
func (c *SSOClient) renewToken(ctx context.Context, startUrl string) (*TokenResult, error) {
	key := c.storage.basePath + "\x00" + startUrl

	renewals.Lock()
	r := renewals.running[key]
	if r == nil {
		r = &renewal{done: make(chan struct{})}
		renewals.running[key] = r
		go func() {
			r.token, r.err = c.renewExclusively(context.WithoutCancel(ctx), startUrl)
			renewals.Lock()
			delete(renewals.running, key)
			renewals.Unlock()
			close(r.done)
		}()
	}
	renewals.Unlock()

	select {
	case <-r.done:
		return r.token, r.err
	case <-ctx.Done():
		return nil, newRenewalError(ctx.Err())
	}
}

// renewStoredToken exchanges the stored refresh token and stores the result.
func (c *SSOClient) renewStoredToken(ctx context.Context, startUrl string) (*TokenResult, error) {
	// Read again: a renewal may have finished since the caller looked.
	stored, err := c.storedToken(startUrl)
	if err != nil {
		return nil, err
	}
	if token, err, decided := stored.withoutRenewal(time.Now()); decided {
		return token, err
	}

	oidcClient, err := c.newOIDCAPI(ctx, stored.Region)
	if err != nil {
		return nil, newRenewalError(err)
	}
	output, err := oidcClient.CreateToken(ctx, &ssooidc.CreateTokenInput{
		ClientId:     aws.String(stored.ClientId),
		ClientSecret: aws.String(stored.ClientSecret),
		GrantType:    aws.String(RefreshGrantType),
		RefreshToken: aws.String(stored.RefreshToken),
	})
	if err != nil {
		if isSessionEnded(err) {
			return c.endSession(startUrl, stored)
		}
		return nil, newRenewalError(err)
	}
	if aws.ToString(output.AccessToken) == "" {
		return nil, newRenewalError(errors.New("AWS returned no access token"))
	}

	next := *stored
	next.AccessToken = aws.ToString(output.AccessToken)
	next.ExpiresAt = time.Now().Add(time.Duration(output.ExpiresIn) * time.Second)
	if tokenType := aws.ToString(output.TokenType); tokenType != "" {
		next.TokenType = tokenType
	}
	if refreshToken := aws.ToString(output.RefreshToken); refreshToken != "" {
		next.RefreshToken = refreshToken
	}
	current, err := c.storage.ReplaceToken(startUrl, stored, &next)
	if err != nil {
		// The new token works, so this call can go on. The next one tries again.
		log.Printf("Error: failed to store a renewed token: %v", err)
		return &next, nil
	}
	return current, nil
}

// endSession records that AWS does not renew the sign-in any more. Its secrets
// are of no use then and are removed; accounts and mappings stay.
func (c *SSOClient) endSession(startUrl string, refused *TokenResult) (*TokenResult, error) {
	current, err := c.storage.ReplaceToken(startUrl, refused, &TokenResult{
		TokenType: refused.TokenType,
		ExpiresAt: refused.ExpiresAt,
		StartUrl:  refused.StartUrl,
		Region:    refused.Region,
		Ended:     true,
	})
	if err != nil {
		log.Printf("Error: failed to record the end of an AWS sign-in: %v", err)
		return nil, ErrSignInRequired
	}
	// Not Ended when the user signed in again, or another Bridge process
	// renewed the token, while AWS was refusing this one.
	if current.usable(time.Now()) {
		return current, nil
	}
	return nil, ErrSignInRequired
}
