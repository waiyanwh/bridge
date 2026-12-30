package aws

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sso"
	ssotypes "github.com/aws/aws-sdk-go-v2/service/sso/types"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc/types"
)

const (
	// ClientName is the name used when registering with AWS SSO OIDC
	ClientName = "bridge-k8s-dashboard"
	// ClientType for public clients (no secret)
	ClientType = "public"
	// GrantType for device authorization flow
	GrantType = "urn:ietf:params:oauth:grant-type:device_code"
)

// SSOClient handles AWS SSO OIDC operations using native SDK
type SSOClient struct {
	storage    *Storage
	pending    *pendingAuthorizations
	newSSOAPI  func(ctx context.Context, region string) (ssoAPI, error)
	newOIDCAPI func(ctx context.Context, region string) (oidcAPI, error)
}

// NewSSOClient creates a new SSO client
func NewSSOClient() *SSOClient {
	return &SSOClient{
		storage:    NewStorage(),
		pending:    newPendingAuthorizations(),
		newSSOAPI:  createSSOClient,
		newOIDCAPI: createOIDCClient,
	}
}

// DeviceAuthorization is a started device authorization, as far as anyone
// outside this package needs to know it. The device code and the client secret
// stay in memory here; ID refers to them.
type DeviceAuthorization struct {
	ID                      string
	UserCode                string
	VerificationUri         string
	VerificationUriComplete string
	ExpiresIn               int32
	Interval                int32
}

// TokenResult contains the access token after successful authorization, with what
// is needed to renew it. This is the content of a token file; it never leaves
// the backend.
type TokenResult struct {
	AccessToken  string    `json:"accessToken"`
	TokenType    string    `json:"tokenType"`
	ExpiresAt    time.Time `json:"expiresAt"`
	RefreshToken string    `json:"refreshToken,omitempty"`
	StartUrl     string    `json:"startUrl"`
	Region       string    `json:"region"`

	// The client registration the refresh token belongs to. Missing in files
	// written by earlier versions of Bridge.
	ClientId        string    `json:"clientId,omitempty"`
	ClientSecret    string    `json:"clientSecret,omitempty"`
	ClientExpiresAt time.Time `json:"clientExpiresAt,omitzero"`

	// Ended is set when AWS refused to renew the sign-in.
	Ended bool `json:"ended,omitempty"`
}

// Account represents an AWS account accessible via SSO
type Account struct {
	AccountId   string `json:"accountId"`
	AccountName string `json:"accountName"`
	EmailAddr   string `json:"emailAddress"`
}

// AccountWithRoles represents an account with its available roles
type AccountWithRoles struct {
	Account
	Roles []string `json:"roles"`
}

// SSOSession represents a stored SSO session with its accounts
type SSOSession struct {
	Name        string             `json:"name"`
	StartUrl    string             `json:"startUrl"`
	Region      string             `json:"region"`
	Accounts    []AccountWithRoles `json:"accounts"`
	LastSynced  time.Time          `json:"lastSynced"`
	TokenExpiry time.Time          `json:"tokenExpiry,omitempty"`
}

// RoleCredentials represents temporary AWS credentials for a role
type RoleCredentials struct {
	AccessKeyId     string    `json:"accessKeyId"`
	SecretAccessKey string    `json:"secretAccessKey"`
	SessionToken    string    `json:"sessionToken"`
	Expiration      time.Time `json:"expiration"`
}

// SessionStatus represents the status of an SSO session
type SessionStatus struct {
	Name        string    `json:"name"`
	StartUrl    string    `json:"startUrl"`
	Region      string    `json:"region"`
	IsLoggedIn  bool      `json:"isLoggedIn"`
	TokenExpiry time.Time `json:"tokenExpiry,omitempty"`
	LastSynced  time.Time `json:"lastSynced,omitempty"`
	// Renewable is true when Bridge renews the access token by itself, so that
	// TokenExpiry is not when the sign-in ends.
	Renewable bool `json:"renewable,omitempty"`
	// SessionEnded is true when a renewable sign-in cannot be renewed any more.
	// Bridge does not know when that happened.
	SessionEnded bool `json:"sessionEnded,omitempty"`
}

// StartDeviceAuthorization initiates the device authorization flow using native AWS SDK
func (c *SSOClient) StartDeviceAuthorization(ctx context.Context, startUrl, region string) (*DeviceAuthorization, error) {
	oidcClient, err := c.newOIDCAPI(ctx, region)
	if err != nil {
		return nil, err
	}

	// Step 1: Register client with AWS SSO OIDC
	registerOutput, err := oidcClient.RegisterClient(ctx, &ssooidc.RegisterClientInput{
		ClientName: aws.String(ClientName),
		ClientType: aws.String(ClientType),
		Scopes:     []string{"sso:account:access"},
	})
	if err != nil {
		return nil, fmt.Errorf("failed to register client: %w", err)
	}

	// Step 2: Start device authorization
	authOutput, err := oidcClient.StartDeviceAuthorization(ctx, &ssooidc.StartDeviceAuthorizationInput{
		ClientId:     registerOutput.ClientId,
		ClientSecret: registerOutput.ClientSecret,
		StartUrl:     aws.String(startUrl),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to start device authorization: %w", err)
	}

	// Usually there is no such file; a leftover is not worth failing for.
	_ = c.storage.DeletePendingAuth(startUrl)

	var clientExpiresAt time.Time
	if registerOutput.ClientSecretExpiresAt > 0 {
		clientExpiresAt = time.Unix(registerOutput.ClientSecretExpiresAt, 0)
	}
	id, err := c.pending.add(pendingAuthorization{
		deviceCode:      aws.ToString(authOutput.DeviceCode),
		clientId:        aws.ToString(registerOutput.ClientId),
		clientSecret:    aws.ToString(registerOutput.ClientSecret),
		clientExpiresAt: clientExpiresAt,
		startUrl:        startUrl,
		region:          region,
	}, time.Duration(authOutput.ExpiresIn)*time.Second)
	if err != nil {
		return nil, err
	}

	return &DeviceAuthorization{
		ID:                      id,
		UserCode:                aws.ToString(authOutput.UserCode),
		VerificationUri:         aws.ToString(authOutput.VerificationUri),
		VerificationUriComplete: aws.ToString(authOutput.VerificationUriComplete),
		ExpiresIn:               authOutput.ExpiresIn,
		Interval:                authOutput.Interval,
	}, nil
}

// ErrTokenNotStored is returned when AWS issued a token that Bridge could not
// save. The user is not signed in then: every later call reads the saved token.
var ErrTokenNotStored = errors.New("AWS approved the sign-in, but Bridge could not save it in its data directory (.bridge in your home directory)")

// How CompleteDeviceAuthorization polls, whatever AWS suggested.
const (
	devicePollInterval = 5 * time.Second
	devicePollTimeout  = 5 * time.Minute
)

// CompleteDeviceAuthorization waits until the user has approved the device
// authorization with this ID, and stores the token.
//
// An ID works once: it is forgotten as soon as the wait begins, so nothing is
// left behind whether the wait ends with a token, a refusal, a timeout or a
// cancelled request. The error is ErrDeviceAuthorizationNotFound for an ID
// that is unknown, used or expired, and wraps ErrTokenNotStored when the token
// could not be saved.
func (c *SSOClient) CompleteDeviceAuthorization(ctx context.Context, id string) (*TokenResult, error) {
	auth, ok := c.pending.take(id)
	if !ok {
		return nil, ErrDeviceAuthorizationNotFound
	}
	return c.pollForToken(ctx, auth, devicePollInterval, devicePollTimeout)
}

// sleepContext waits for d, or until ctx ends, whichever comes first. A
// cancelled request must not keep its goroutine asleep between polls.
func sleepContext(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// pollForToken polls for the token using native AWS SDK
func (c *SSOClient) pollForToken(ctx context.Context, auth pendingAuthorization, pollInterval, timeout time.Duration) (*TokenResult, error) {
	oidcClient, err := c.newOIDCAPI(ctx, auth.region)
	if err != nil {
		return nil, err
	}

	deadline := time.Now().Add(timeout)

	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
			// Attempt to create token
			tokenOutput, err := oidcClient.CreateToken(ctx, &ssooidc.CreateTokenInput{
				ClientId:     aws.String(auth.clientId),
				ClientSecret: aws.String(auth.clientSecret),
				DeviceCode:   aws.String(auth.deviceCode),
				GrantType:    aws.String(GrantType),
			})

			if err != nil {
				// Check for specific SSO OIDC exceptions
				var authPending *types.AuthorizationPendingException
				var slowDown *types.SlowDownException
				var expiredToken *types.ExpiredTokenException
				var accessDenied *types.AccessDeniedException

				if errors.As(err, &authPending) {
					// Authorization is still pending, wait and retry
					if err := sleepContext(ctx, pollInterval); err != nil {
						return nil, err
					}
					continue
				}
				if errors.As(err, &slowDown) {
					// We're polling too fast, increase interval
					pollInterval += 5 * time.Second
					if err := sleepContext(ctx, pollInterval); err != nil {
						return nil, err
					}
					continue
				}
				if errors.As(err, &expiredToken) {
					return nil, fmt.Errorf("device code expired, please start authorization again")
				}
				if errors.As(err, &accessDenied) {
					return nil, fmt.Errorf("access denied: user rejected authorization or session expired")
				}

				// Check error message for authorization pending (fallback)
				if strings.Contains(err.Error(), "AuthorizationPendingException") ||
					strings.Contains(err.Error(), "authorization_pending") {
					if err := sleepContext(ctx, pollInterval); err != nil {
						return nil, err
					}
					continue
				}
				if strings.Contains(err.Error(), "SlowDownException") ||
					strings.Contains(err.Error(), "slow_down") {
					pollInterval += 5 * time.Second
					if err := sleepContext(ctx, pollInterval); err != nil {
						return nil, err
					}
					continue
				}

				return nil, fmt.Errorf("token creation failed: %w", err)
			}

			// Success! Token received
			expiresAt := time.Now().Add(time.Duration(tokenOutput.ExpiresIn) * time.Second)

			result := &TokenResult{
				AccessToken:  aws.ToString(tokenOutput.AccessToken),
				TokenType:    aws.ToString(tokenOutput.TokenType),
				ExpiresAt:    expiresAt,
				RefreshToken: aws.ToString(tokenOutput.RefreshToken),
				StartUrl:     auth.startUrl,
				Region:       auth.region,

				ClientId:        auth.clientId,
				ClientSecret:    auth.clientSecret,
				ClientExpiresAt: auth.clientExpiresAt,
			}

			// Store the token
			if err := c.storage.StoreToken(auth.startUrl, result); err != nil {
				log.Printf("Error: failed to store token: %v", err)
				return nil, tokenNotStoredError(err)
			}

			return result, nil
		}
	}

	return nil, fmt.Errorf("authorization timed out")
}

// tokenNotStoredError explains why a token could not be saved. It is shown to
// the user, so it takes only the cause from err and not the path of the file.
func tokenNotStoredError(err error) error {
	var cause syscall.Errno
	if errors.As(err, &cause) {
		return fmt.Errorf("%w: %v", ErrTokenNotStored, cause)
	}
	return ErrTokenNotStored
}

// listAccounts lists every AWS account the token gives access to.
func listAccounts(ctx context.Context, api ssoAPI, accessToken string) ([]Account, error) {
	var accounts []Account
	var nextToken *string

	for {
		output, err := api.ListAccounts(ctx, &sso.ListAccountsInput{
			AccessToken: aws.String(accessToken),
			NextToken:   nextToken,
		})
		if err != nil {
			return nil, fmt.Errorf("failed to list accounts: %w", err)
		}

		for _, acc := range output.AccountList {
			accounts = append(accounts, Account{
				AccountId:   aws.ToString(acc.AccountId),
				AccountName: aws.ToString(acc.AccountName),
				EmailAddr:   aws.ToString(acc.EmailAddress),
			})
		}

		if output.NextToken == nil {
			return accounts, nil
		}
		nextToken = output.NextToken
	}
}

// listAccountRoles lists the names of all roles of an account.
func listAccountRoles(ctx context.Context, api ssoAPI, accessToken, accountId string) ([]string, error) {
	roles := []string{}
	var nextToken *string

	for {
		output, err := api.ListAccountRoles(ctx, &sso.ListAccountRolesInput{
			AccessToken: aws.String(accessToken),
			AccountId:   aws.String(accountId),
			NextToken:   nextToken,
		})
		if err != nil {
			return nil, fmt.Errorf("failed to list account roles: %w", err)
		}

		for _, role := range output.RoleList {
			roles = append(roles, aws.ToString(role.RoleName))
		}

		if output.NextToken == nil {
			return roles, nil
		}
		nextToken = output.NextToken
	}
}

// getRoleCredentials fetches temporary credentials for a role using native AWS SDK
// This is the "Leapp Secret" - we get the credentials directly without needing SSO config
func getRoleCredentials(ctx context.Context, api ssoAPI, accessToken, accountId, roleName string) (*RoleCredentials, error) {
	output, err := api.GetRoleCredentials(ctx, &sso.GetRoleCredentialsInput{
		AccessToken: aws.String(accessToken),
		AccountId:   aws.String(accountId),
		RoleName:    aws.String(roleName),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to get role credentials: %w", err)
	}

	creds := output.RoleCredentials
	if creds == nil {
		// The field is a pointer. Credentials are also refreshed outside of
		// requests, where a nil dereference would end the whole process.
		return nil, fmt.Errorf("failed to get role credentials: AWS returned no credentials for role %s in account %s", roleName, accountId)
	}
	expiration := time.UnixMilli(creds.Expiration)

	return &RoleCredentials{
		AccessKeyId:     aws.ToString(creds.AccessKeyId),
		SecretAccessKey: aws.ToString(creds.SecretAccessKey),
		SessionToken:    aws.ToString(creds.SessionToken),
		Expiration:      expiration,
	}, nil
}

// FailedAccount is an account whose roles could not be read during a sync.
type FailedAccount struct {
	AccountId   string `json:"accountId"`
	AccountName string `json:"accountName"`
	Reason      string `json:"reason"` // readable, never contains a credential
	// PreviousRolesKept is true when the session still has this account, with
	// the roles of the last sync that could read them. Otherwise the account is
	// missing from the session.
	PreviousRolesKept bool `json:"previousRolesKept"`
}

// SyncSession fetches all accounts and roles for a session and stores them.
//
// An account whose roles cannot be read is returned in failed. It keeps the
// roles of the previous sync, unless AWS says that the account is gone or no
// longer accessible; then it is left out of the session.
//
// Nothing is stored when the accounts cannot be listed, the sign-in is refused,
// or ctx ends: the previous accounts are better than a list that is missing
// whatever had not been read yet. For the same reason the stored session is
// returned as it is when the roles of no account at all could be read.
func (c *SSOClient) SyncSession(ctx context.Context, sessionName, startUrl, region string) (session *SSOSession, failed []FailedAccount, err error) {
	// Get token for this session
	token, err := c.validToken(ctx, startUrl)
	if err != nil {
		return nil, nil, err
	}

	api, err := c.newSSOAPI(ctx, region)
	if err != nil {
		return nil, nil, err
	}

	// List all accounts
	accounts, err := listAccounts(ctx, api, token.AccessToken)
	if err != nil {
		return nil, nil, err
	}

	// List the roles of every account. Each result goes to the place of its
	// account, so the order stays the one AWS lists the accounts in.
	type roleResult struct {
		roles []string
		err   error
	}
	results := make([]roleResult, len(accounts))
	forEachBounded(ctx, len(accounts), maxConcurrentAWSCalls, func(i int) {
		roles, err := listAccountRoles(ctx, api, token.AccessToken, accounts[i].AccountId)
		results[i] = roleResult{roles: roles, err: err}
	})
	if err := ctx.Err(); err != nil {
		return nil, nil, fmt.Errorf("failed to list account roles: %w", err)
	}

	// The roles each account had until now. Read only when they are needed.
	var previous *SSOSession
	previousRoles := map[string][]string{}
	for _, result := range results {
		if result.err != nil {
			previous = c.previousSession(sessionName, startUrl)
			break
		}
	}
	if previous != nil {
		for _, acc := range previous.Accounts {
			previousRoles[acc.AccountId] = acc.Roles
		}
	}

	accountsWithRoles := make([]AccountWithRoles, 0, len(accounts))
	for i, acc := range accounts {
		if err := results[i].err; err != nil {
			var unauthorized *ssotypes.UnauthorizedException
			if errors.As(err, &unauthorized) {
				return nil, nil, err // the sign-in ended; this is not about the account
			}
			reason := accountFailureReason(err)
			log.Printf("Warning: failed to list roles for account %s: %s", acc.AccountId, reason)
			roles, known := previousRoles[acc.AccountId]
			keep := known && !isAccessGone(err)
			failed = append(failed, FailedAccount{AccountId: acc.AccountId, AccountName: acc.AccountName, Reason: reason, PreviousRolesKept: keep})
			if keep {
				accountsWithRoles = append(accountsWithRoles, AccountWithRoles{Account: acc, Roles: roles})
			}
			continue
		}
		accountsWithRoles = append(accountsWithRoles, AccountWithRoles{Account: acc, Roles: results[i].roles})
	}

	if previous != nil && len(failed) == len(accounts) {
		for i := range failed {
			_, failed[i].PreviousRolesKept = previousRoles[failed[i].AccountId]
		}
		return previous, failed, nil
	}

	session = &SSOSession{
		Name:        sessionName,
		StartUrl:    startUrl,
		Region:      region,
		Accounts:    accountsWithRoles,
		LastSynced:  time.Now(),
		TokenExpiry: token.ExpiresAt,
	}

	// Store the session
	if err := c.storage.StoreSession(session); err != nil {
		return nil, nil, fmt.Errorf("failed to store session: %w", err)
	}

	return session, failed, nil
}

// previousSession returns the stored session with this name, or nil when there
// is none or it belongs to another start URL.
func (c *SSOClient) previousSession(sessionName, startUrl string) *SSOSession {
	previous, err := c.storage.GetSession(sessionName)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			log.Printf("Warning: failed to read the previous accounts of session %s: %v", sessionName, err)
		}
		return nil
	}
	if previous.StartUrl != startUrl {
		return nil
	}
	return previous
}

// isAccessGone reports whether AWS says that the account or role does not exist
// for this user any more. Every other error may be gone at the next attempt.
func isAccessGone(err error) bool {
	var notFound *ssotypes.ResourceNotFoundException
	if errors.As(err, &notFound) {
		return true
	}
	// The SDK has no types for these; they arrive as a generic API error.
	var apiErr interface{ ErrorCode() string }
	if errors.As(err, &apiErr) {
		switch apiErr.ErrorCode() {
		case "ForbiddenException", "AccessDeniedException", "AccessDenied":
			return true
		}
	}
	return false
}

// accountFailureReason explains in a sentence why the roles of an account
// could not be read. It is shown to the user, so it is built from the kind of
// error only: the text of an SDK error is long and includes request details.
func accountFailureReason(err error) string {
	var throttled *ssotypes.TooManyRequestsException
	var notFound *ssotypes.ResourceNotFoundException
	var apiErr interface{ ErrorCode() string }
	switch {
	case errors.As(err, &throttled):
		return "AWS is limiting requests at the moment."
	case errors.As(err, &notFound):
		return "AWS no longer lists this account for you."
	case errors.As(err, &apiErr):
		return fmt.Sprintf("AWS refused the request (%s).", apiErr.ErrorCode())
	}
	return "AWS could not be reached."
}

// GetSession retrieves a stored session
func (c *SSOClient) GetSession(sessionName string) (*SSOSession, error) {
	return c.storage.GetSession(sessionName)
}

// ListSessions lists all stored sessions
func (c *SSOClient) ListSessions() ([]SSOSession, error) {
	return c.storage.ListSessions()
}

// DeleteSession removes a stored session, and with it the sign-in it used:
// the token file holds a refresh token and a client secret that would
// otherwise stay usable on disk after the session is gone. The sign-in is kept
// while another session uses the same start URL.
func (c *SSOClient) DeleteSession(sessionName string) error {
	session, err := c.storage.GetSession(sessionName)
	if err != nil {
		// Nothing readable to take the start URL from; remove what there is.
		return c.storage.DeleteSession(sessionName)
	}
	if err := c.storage.DeleteSession(sessionName); err != nil {
		return err
	}

	remaining, err := c.storage.ListSessions()
	if err != nil {
		return fmt.Errorf("session removed, but its sign-in was kept: %w", err)
	}
	for _, other := range remaining {
		if other.StartUrl == session.StartUrl {
			return nil
		}
	}
	if err := c.storage.DeleteToken(session.StartUrl); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("session removed, but its sign-in could not be deleted: %w", err)
	}
	return nil
}

// roleProfile is one AWS profile of the generated config.
type roleProfile struct {
	session *SSOSession
	account *AccountWithRoles
	role    string
	api     ssoAPI // nil when there is no access token to ask with at the moment
	token   string
	creds   *RoleCredentials // nil when AWS did not issue any
	gone    bool             // AWS says the role is not available any more
}

func (p *roleProfile) name() string {
	return fmt.Sprintf("bridge-%s-%s", sanitizeName(p.account.AccountName), sanitizeName(p.role))
}

// GenerateBridgeConfig generates a Bridge-managed AWS config file with STATIC credentials
// This is the "Leapp trick" - kubectl doesn't need to know about SSO at all!
//
// A profile whose credentials cannot be fetched at the moment keeps the entry it
// has in the existing files. When ctx ends before all credentials were fetched,
// the existing files are left as they are.
func (c *SSOClient) GenerateBridgeConfig(ctx context.Context) error {
	sessions, err := c.ListSessions()
	if err != nil {
		return err
	}

	// Collect the profiles first: their order is the order in the files.
	var profiles []roleProfile
	for i := range sessions {
		session := &sessions[i]
		// Get the token for this session
		var api ssoAPI // stays nil when the sign-in cannot be renewed just now
		var accessToken string
		token, err := c.validToken(ctx, session.StartUrl)
		switch {
		case err == nil:
			accessToken = token.AccessToken
			if api, err = c.newSSOAPI(ctx, session.Region); err != nil {
				return err
			}
		case errors.Is(err, ErrRenewalFailed):
			log.Printf("Warning: keeping the previous credentials of session %s: %v", session.Name, err)
		default:
			log.Printf("Warning: session %s is not signed in, skipping credential generation", session.Name)
			continue
		}
		for j := range session.Accounts {
			for _, role := range session.Accounts[j].Roles {
				profiles = append(profiles, roleProfile{session: session, account: &session.Accounts[j], role: role, api: api, token: accessToken})
			}
		}
	}

	forEachBounded(ctx, len(profiles), maxConcurrentAWSCalls, func(i int) {
		p := &profiles[i]
		if p.api == nil {
			return
		}
		// Get temporary credentials using the "Leapp secret"
		creds, err := getRoleCredentials(ctx, p.api, p.token, p.account.AccountId, p.role)
		if err != nil {
			log.Printf("Warning: failed to get credentials for %s/%s: %v", p.account.AccountName, p.role, err)
			p.gone = isAccessGone(err)
			return
		}
		p.creds = creds
	})
	if err := ctx.Err(); err != nil {
		return fmt.Errorf("failed to get role credentials: %w", err)
	}

	var configContent strings.Builder
	var credentialsContent strings.Builder

	// Header comments
	configContent.WriteString("# Bridge-managed AWS config - DO NOT EDIT MANUALLY\n")
	configContent.WriteString("# This file is regenerated automatically\n\n")

	credentialsContent.WriteString("# Bridge-managed AWS credentials - DO NOT EDIT MANUALLY\n")
	credentialsContent.WriteString("# This file is regenerated automatically\n\n")

	var keep []string // profiles to take over from the existing files
	for _, p := range profiles {
		profileName := p.name()
		if p.creds == nil {
			if !p.gone {
				keep = append(keep, profileName)
			}
			continue
		}

		// Write config profile (just region)
		fmt.Fprintf(&configContent, "[profile %s]\n", profileName)
		fmt.Fprintf(&configContent, "region = %s\n", p.session.Region)
		fmt.Fprintf(&configContent, "# Account: %s (%s)\n", p.account.AccountName, p.account.AccountId)
		fmt.Fprintf(&configContent, "# Role: %s\n", p.role)
		fmt.Fprintf(&configContent, "# Expires: %s\n", p.creds.Expiration.Format(time.RFC3339))
		configContent.WriteString("\n")

		// Write credentials (the actual keys)
		fmt.Fprintf(&credentialsContent, "[%s]\n", profileName)
		fmt.Fprintf(&credentialsContent, "aws_access_key_id = %s\n", p.creds.AccessKeyId)
		fmt.Fprintf(&credentialsContent, "aws_secret_access_key = %s\n", p.creds.SecretAccessKey)
		fmt.Fprintf(&credentialsContent, "aws_session_token = %s\n", p.creds.SessionToken)
		credentialsContent.WriteString("\n")
	}

	// Write the config and credentials files (atomically, mode 0600)
	return c.storage.writeAWSFiles(configContent.String(), credentialsContent.String(), keep)
}

// GenerateProfileCredentials generates credentials for a specific profile
// This is called on-demand when a user maps a context to a role
func (c *SSOClient) GenerateProfileCredentials(ctx context.Context, sessionName, accountId, roleName string) (*RoleCredentials, string, error) {
	session, err := c.storage.GetSession(sessionName)
	if err != nil {
		return nil, "", fmt.Errorf("session not found: %w", err)
	}

	token, err := c.validToken(ctx, session.StartUrl)
	if err != nil {
		return nil, "", err
	}

	// Find the account name for the profile name
	var accountName string
	for _, acc := range session.Accounts {
		if acc.AccountId == accountId {
			accountName = acc.AccountName
			break
		}
	}
	if accountName == "" {
		accountName = accountId
	}

	// Get credentials
	api, err := c.newSSOAPI(ctx, session.Region)
	if err != nil {
		return nil, "", err
	}
	creds, err := getRoleCredentials(ctx, api, token.AccessToken, accountId, roleName)
	if err != nil {
		return nil, "", err
	}

	// Generate profile name
	profileName := fmt.Sprintf("bridge-%s-%s", sanitizeName(accountName), sanitizeName(roleName))

	// Write credentials to Bridge's managed files
	configEntry := fmt.Sprintf("\n[profile %s]\nregion = %s\n# Account: %s (%s)\n# Role: %s\n# Expires: %s\n",
		profileName, session.Region, accountName, accountId, roleName, creds.Expiration.Format(time.RFC3339))
	credEntry := fmt.Sprintf("\n[%s]\naws_access_key_id = %s\naws_secret_access_key = %s\naws_session_token = %s\n",
		profileName, creds.AccessKeyId, creds.SecretAccessKey, creds.SessionToken)

	if err := c.storage.upsertAWSProfile(profileName, configEntry, credEntry); err != nil {
		return nil, "", err
	}

	return creds, profileName, nil
}

// GetBridgeConfigPath returns the path to Bridge's managed AWS config
func GetBridgeConfigPath() string {
	homeDir, _ := os.UserHomeDir()
	return filepath.Join(homeDir, ".bridge", "aws", "config")
}

// GetBridgeCredentialsPath returns the path to Bridge's managed AWS credentials
func GetBridgeCredentialsPath() string {
	homeDir, _ := os.UserHomeDir()
	return filepath.Join(homeDir, ".bridge", "aws", "credentials")
}

// GetSessionStatus tells whether a start URL is signed in, from the stored token
// alone. An expired access token that can be renewed counts as signed in; it is
// renewed by the next call that needs it, not here.
func (c *SSOClient) GetSessionStatus(startUrl string) (*SessionStatus, error) {
	token, err := c.storage.GetToken(startUrl)

	status := &SessionStatus{
		StartUrl:   startUrl,
		IsLoggedIn: false,
	}

	if err != nil {
		return status, nil
	}

	now := time.Now()
	status.Renewable = token.renewable(now)
	status.IsLoggedIn = token.usable(now) || status.Renewable
	status.SessionEnded = !status.IsLoggedIn && (token.Ended || token.hasRefreshData())
	status.TokenExpiry = token.ExpiresAt
	status.Region = token.Region

	return status, nil
}

// RefreshCredentialsForContext refreshes credentials for a mapped context
func (c *SSOClient) RefreshCredentialsForContext(ctx context.Context, contextName string) (*RoleCredentials, string, error) {
	mapping, err := c.storage.GetContextMapping(contextName)
	if err != nil {
		return nil, "", fmt.Errorf("no mapping found for context: %w", err)
	}

	return c.GenerateProfileCredentials(ctx, mapping.SessionName, mapping.AccountId, mapping.RoleName)
}

// Helper function to sanitize names for profile names
func sanitizeName(name string) string {
	result := make([]byte, 0, len(name))
	for i := 0; i < len(name); i++ {
		c := name[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			if c >= 'A' && c <= 'Z' {
				c = c + 32 // lowercase
			}
			result = append(result, c)
		} else if c == ' ' {
			result = append(result, '-')
		}
	}
	return string(result)
}
