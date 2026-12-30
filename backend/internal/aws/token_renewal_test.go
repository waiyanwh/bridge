package aws

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
	oidctypes "github.com/aws/aws-sdk-go-v2/service/ssooidc/types"
)

const (
	fakeRefreshToken = "fake-refresh-token-1"
	fakeClientSecret = "fake-client-secret"
)

// renewingOIDC answers every CreateToken with renew. Safe for concurrent use.
type renewingOIDC struct {
	fakeOIDC
	mu       sync.Mutex
	requests []*ssooidc.CreateTokenInput
	renew    func(ctx context.Context) (*ssooidc.CreateTokenOutput, error)
}

func (f *renewingOIDC) CreateToken(ctx context.Context, in *ssooidc.CreateTokenInput, _ ...func(*ssooidc.Options)) (*ssooidc.CreateTokenOutput, error) {
	f.mu.Lock()
	f.requests = append(f.requests, in)
	f.mu.Unlock()
	return f.renew(ctx)
}

func (f *renewingOIDC) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests)
}

func renewsTo(accessToken, refreshToken string) func(context.Context) (*ssooidc.CreateTokenOutput, error) {
	return func(context.Context) (*ssooidc.CreateTokenOutput, error) {
		output := &ssooidc.CreateTokenOutput{AccessToken: aws.String(accessToken), ExpiresIn: 3600}
		if refreshToken != "" {
			output.RefreshToken = aws.String(refreshToken)
		}
		return output, nil
	}
}

func failsWith(err error) func(context.Context) (*ssooidc.CreateTokenOutput, error) {
	return func(context.Context) (*ssooidc.CreateTokenOutput, error) { return nil, err }
}

// renewableToken has an access token that expires after left, and everything a
// renewal needs.
func renewableToken(left time.Duration) *TokenResult {
	return &TokenResult{
		AccessToken: testToken, TokenType: "Bearer", ExpiresAt: time.Now().Add(left).UTC().Truncate(time.Second),
		RefreshToken: fakeRefreshToken, StartUrl: testStartURL, Region: "eu-west-1",
		ClientId: "fake-client", ClientSecret: fakeClientSecret, ClientExpiresAt: time.Now().Add(24 * time.Hour).UTC().Truncate(time.Second),
	}
}

func newRenewalClient(t *testing.T, oidc oidcAPI, token *TokenResult) *SSOClient {
	t.Helper()
	client := newTestClient(t, &fakeSSO{accounts: 4}, oidc)
	if err := client.storage.StoreToken(testStartURL, token); err != nil {
		t.Fatal(err)
	}
	return client
}

func storedTestToken(t *testing.T, client *SSOClient) *TokenResult {
	t.Helper()
	token, err := client.storage.GetToken(testStartURL)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func statusOf(t *testing.T, client *SSOClient) *SessionStatus {
	t.Helper()
	status, err := client.GetSessionStatus(testStartURL)
	if err != nil {
		t.Fatal(err)
	}
	return status
}

// captureLog returns what is logged until the test ends.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var output bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&output)
	t.Cleanup(func() { log.SetOutput(previous) })
	return &output
}

func assertNoSecrets(t *testing.T, texts ...string) {
	t.Helper()
	for _, text := range texts {
		for _, secret := range []string{testToken, fakeRefreshToken, fakeClientSecret, "fake-renewed"} {
			if strings.Contains(text, secret) {
				t.Errorf("%q is shown in %q", secret, text)
			}
		}
	}
}

func TestDeviceAuthorizationStoresTheClientRegistration(t *testing.T) {
	expiry := time.Now().Add(24 * time.Hour).Unix()
	client := newTestClient(t, nil, &registeringOIDC{expiresAt: expiry})
	started, err := client.StartDeviceAuthorization(context.Background(), testStartURL, "us-east-1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.CompleteDeviceAuthorization(context.Background(), started.ID); err != nil {
		t.Fatal(err)
	}
	token := storedTestToken(t, client)
	if token.ClientId != "fake-client" || token.ClientSecret != fakeClientSecret || token.ClientExpiresAt.Unix() != expiry || token.RefreshToken != fakeRefreshToken {
		t.Error("the token file lacks what a renewal needs")
	}
	info, err := os.Stat(filepath.Join(client.storage.tokensDir(), hashStartUrl(testStartURL)+".json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, err = %v", info.Mode(), err)
	}
	if status := statusOf(t, client); !status.IsLoggedIn || !status.Renewable {
		t.Errorf("status = %+v", status)
	}
}

type registeringOIDC struct {
	fakeOIDC
	expiresAt int64
}

func (f *registeringOIDC) RegisterClient(ctx context.Context, in *ssooidc.RegisterClientInput, _ ...func(*ssooidc.Options)) (*ssooidc.RegisterClientOutput, error) {
	output, err := f.fakeOIDC.RegisterClient(ctx, in)
	output.ClientSecretExpiresAt = f.expiresAt
	return output, err
}

func (f *registeringOIDC) CreateToken(ctx context.Context, _ *ssooidc.CreateTokenInput, _ ...func(*ssooidc.Options)) (*ssooidc.CreateTokenOutput, error) {
	return renewsTo("fake-new-token", fakeRefreshToken)(ctx)
}

func TestExpiredTokenIsRenewed(t *testing.T) {
	for name, test := range map[string]struct {
		left        time.Duration
		returned    string // refresh token in the answer
		wantRefresh string
	}{
		"expired, refresh token kept":    {-3 * time.Hour, "", fakeRefreshToken},
		"expired, refresh token rotated": {-3 * time.Hour, "fake-refresh-token-2", "fake-refresh-token-2"},
		"about to expire":                {2 * time.Minute, "", fakeRefreshToken},
	} {
		t.Run(name, func(t *testing.T) {
			oidc := &renewingOIDC{renew: renewsTo("fake-renewed", test.returned)}
			before := renewableToken(test.left)
			client := newRenewalClient(t, oidc, before)
			var region string
			client.newOIDCAPI = func(_ context.Context, r string) (oidcAPI, error) { region = r; return oidc, nil }
			if status := statusOf(t, client); !status.IsLoggedIn || !status.Renewable || status.SessionEnded || !status.TokenExpiry.Equal(before.ExpiresAt) {
				t.Errorf("status before = %+v", status)
			}

			if _, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1"); err != nil {
				t.Fatal(err)
			}
			// The renewed token is good for the next call too.
			if _, _, err := client.GenerateProfileCredentials(context.Background(), "corp", "1", "Admin"); err != nil {
				t.Fatal(err)
			}

			want := []*ssooidc.CreateTokenInput{{
				ClientId: aws.String("fake-client"), ClientSecret: aws.String(fakeClientSecret),
				GrantType: aws.String("refresh_token"), RefreshToken: aws.String(fakeRefreshToken),
			}}
			if !reflect.DeepEqual(oidc.requests, want) || region != "eu-west-1" {
				t.Errorf("%d requests in %q, want one refresh_token request in the region of the sign-in", len(oidc.requests), region)
			}
			after := storedTestToken(t, client)
			if after.AccessToken != "fake-renewed" || after.RefreshToken != test.wantRefresh || time.Until(after.ExpiresAt) < 55*time.Minute {
				t.Error("the renewed token was not stored")
			}
			if after.ClientSecret != before.ClientSecret || !after.ClientExpiresAt.Equal(before.ClientExpiresAt) || after.Region != before.Region || after.StartUrl != before.StartUrl {
				t.Error("the renewal lost something of the stored token")
			}
		})
	}
}

func TestFreshTokenIsNotRenewed(t *testing.T) {
	oidc := &renewingOIDC{renew: renewsTo("fake-renewed", "")}
	client := newRenewalClient(t, oidc, renewableToken(time.Hour))
	if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.AccessToken != testToken || oidc.calls() != 0 {
		t.Errorf("%d renewals, err = %v", oidc.calls(), err)
	}
}

// The handlers and the client manager have their own clients for the same files.
func TestConcurrentCallersShareOneRenewal(t *testing.T) {
	const otherURL = "https://other.example.invalid/start"
	oidc := &renewingOIDC{renew: func(ctx context.Context) (*ssooidc.CreateTokenOutput, error) {
		_ = sleepContext(ctx, 20*time.Millisecond)
		return renewsTo("fake-renewed", "fake-refresh-token-2")(ctx)
	}}
	first := newRenewalClient(t, oidc, renewableToken(-time.Hour))
	other := renewableToken(-time.Hour)
	other.StartUrl = otherURL
	if err := first.storage.StoreToken(otherURL, other); err != nil {
		t.Fatal(err)
	}
	second := *first
	second.storage = NewStorageAt(first.storage.basePath)

	var callers sync.WaitGroup
	var failed atomic.Int32
	for i := range 60 {
		callers.Add(1)
		go func() {
			defer callers.Done()
			client, startURL := []*SSOClient{first, &second}[i%2], []string{testStartURL, otherURL}[i/2%2]
			token, err := client.validToken(context.Background(), startURL)
			if err != nil || token.AccessToken != "fake-renewed" || token.StartUrl != startURL {
				failed.Add(1)
			}
			if _, err := client.GetSessionStatus(startURL); err != nil {
				failed.Add(1)
			}
		}()
	}
	callers.Wait()
	if failed.Load() != 0 || oidc.calls() != 2 {
		t.Errorf("%d callers failed, %d renewals; want one for each of the two start URLs", failed.Load(), oidc.calls())
	}
	for _, startURL := range []string{testStartURL, otherURL} {
		if token, err := first.storage.GetToken(startURL); err != nil || token.AccessToken != "fake-renewed" || token.StartUrl != startURL {
			t.Errorf("%s: the renewed token was not stored (%v)", startURL, err)
		}
	}
}

// AWS may already have replaced the refresh token, so the answer must not be lost.
func TestRenewalOutlivesTheRequestThatStartedIt(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	oidc := &renewingOIDC{renew: func(ctx context.Context) (*ssooidc.CreateTokenOutput, error) {
		close(started)
		<-release
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		return renewsTo("fake-renewed", "fake-refresh-token-2")(ctx)
	}}
	client := newRenewalClient(t, oidc, renewableToken(-time.Hour))
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-started; cancel() }()
	if _, err := client.validToken(ctx, testStartURL); !errors.Is(err, context.Canceled) || !errors.Is(err, ErrRenewalFailed) || errors.Is(err, ErrSignInRequired) {
		t.Errorf("err = %v", err)
	}
	close(release)
	if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.RefreshToken != "fake-refresh-token-2" {
		t.Errorf("err = %v", err)
	}
	if oidc.calls() != 1 {
		t.Errorf("%d renewals", oidc.calls())
	}
}

func TestRefusedRenewalEndsTheSession(t *testing.T) {
	leaky := aws.String("refused " + fakeRefreshToken + " " + fakeClientSecret)
	for _, left := range []time.Duration{-time.Hour, 2 * time.Minute} {
		for _, refusal := range []error{
			&oidctypes.InvalidGrantException{Message: leaky}, &oidctypes.ExpiredTokenException{Message: leaky},
			&oidctypes.InvalidClientException{Message: leaky}, &oidctypes.UnauthorizedClientException{Message: leaky},
		} {
			t.Run(fmt.Sprintf("%T, %v left", refusal, left), func(t *testing.T) {
				logged := captureLog(t)
				oidc := &renewingOIDC{renew: failsWith(fmt.Errorf("operation error SSO OIDC: CreateToken, %w", refusal))}
				client := newRenewalClient(t, oidc, renewableToken(left))
				session := &SSOSession{Name: "corp", StartUrl: testStartURL, Region: "us-east-1", Accounts: []AccountWithRoles{{Account: Account{AccountId: "1"}, Roles: []string{"Admin"}}}}
				if err := client.storage.StoreSession(session); err != nil {
					t.Fatal(err)
				}
				if err := client.storage.SetContextMapping(ContextMapping{ContextName: "prod", SessionName: "corp", AccountId: "1", RoleName: "Admin"}); err != nil {
					t.Fatal(err)
				}

				for range 2 {
					_, _, err := client.RefreshCredentialsForContext(context.Background(), "prod")
					if !errors.Is(err, ErrSignInRequired) || errors.Is(err, ErrRenewalFailed) {
						t.Fatalf("err = %v", err)
					}
					assertNoSecrets(t, err.Error())
				}
				if oidc.calls() != 1 {
					t.Errorf("%d renewals, want no more after the refusal", oidc.calls())
				}
				if status := statusOf(t, client); status.IsLoggedIn || status.Renewable || !status.SessionEnded {
					t.Errorf("status = %+v", status)
				}
				if stored := storedTestToken(t, client); stored.AccessToken+stored.RefreshToken+stored.ClientSecret != "" {
					t.Error("the secrets of the ended session were kept")
				}
				if after, err := client.GetSession("corp"); err != nil || !reflect.DeepEqual(after.Accounts, session.Accounts) {
					t.Errorf("accounts = %+v, %v", after, err)
				}
				if _, err := client.storage.GetContextMapping("prod"); err != nil {
					t.Error(err)
				}
				assertNoSecrets(t, logged.String())

				// Signing in again starts afresh.
				if err := client.storage.StoreToken(testStartURL, renewableToken(time.Hour)); err != nil {
					t.Fatal(err)
				}
				if status := statusOf(t, client); !status.IsLoggedIn || !status.Renewable || status.SessionEnded {
					t.Errorf("status after a new sign-in = %+v", status)
				}
			})
		}
	}
}

func TestExpiredClientRegistrationEndsTheSession(t *testing.T) {
	token := renewableToken(-time.Hour)
	token.ClientExpiresAt = time.Now().Add(-time.Minute)
	oidc := &renewingOIDC{renew: renewsTo("fake-renewed", "")}
	client := newRenewalClient(t, oidc, token)
	if _, err := client.validToken(context.Background(), testStartURL); !errors.Is(err, ErrSignInRequired) || oidc.calls() != 0 {
		t.Errorf("%d renewals, err = %v", oidc.calls(), err)
	}
	if status := statusOf(t, client); status.IsLoggedIn || status.Renewable || !status.SessionEnded {
		t.Errorf("status = %+v", status)
	}
}

func TestTransientFailureKeepsTheSession(t *testing.T) {
	leak := testToken + fakeRefreshToken + fakeClientSecret
	for name, test := range map[string]struct {
		err  error
		text string
	}{
		"network":      {errors.New("dial tcp: " + leak), "AWS could not be reached."},
		"throttled":    {&oidctypes.SlowDownException{Message: &leak}, "AWS is limiting requests at the moment."},
		"server error": {&oidctypes.InternalServerException{Message: &leak}, "AWS answered with an error (InternalServerException)."},
		"denied":       {&oidctypes.AccessDeniedException{Message: &leak}, "AWS answered with an error (AccessDeniedException)."},
		"timeout":      {fmt.Errorf("%s: %w", leak, context.DeadlineExceeded), "AWS did not answer in time."},
		"cancelled":    {fmt.Errorf("%s: %w", leak, context.Canceled), "The request was cancelled."},
	} {
		t.Run(name, func(t *testing.T) {
			logged := captureLog(t)
			oidc := &renewingOIDC{renew: failsWith(test.err)}
			before := renewableToken(-time.Hour)
			client := newRenewalClient(t, oidc, before)
			_, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1")
			if !errors.Is(err, ErrRenewalFailed) || !errors.Is(err, test.err) || errors.Is(err, ErrSignInRequired) || !strings.Contains(err.Error(), test.text) {
				t.Fatalf("err = %v", err)
			}
			assertNoSecrets(t, err.Error(), logged.String())
			if after := storedTestToken(t, client); !reflect.DeepEqual(after, before) {
				t.Error("the stored token changed")
			}
			if status := statusOf(t, client); !status.IsLoggedIn || !status.Renewable || status.SessionEnded {
				t.Errorf("status = %+v", status)
			}

			oidc.renew = renewsTo("fake-renewed", "")
			if _, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1"); err != nil || oidc.calls() != 2 {
				t.Errorf("retry: %d renewals, err = %v", oidc.calls(), err)
			}
		})
	}
}

func TestTransientFailureWithATokenThatStillWorks(t *testing.T) {
	logged := captureLog(t)
	client := newRenewalClient(t, &renewingOIDC{renew: failsWith(errors.New("dial tcp: " + fakeRefreshToken))}, renewableToken(2*time.Minute))
	if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.AccessToken != testToken {
		t.Errorf("err = %v", err)
	}
	assertNoSecrets(t, logged.String())
}

func TestTokenFileWithoutClientRegistration(t *testing.T) {
	oidc := &renewingOIDC{renew: renewsTo("fake-renewed", "")}
	client := newTestClient(t, &fakeSSO{accounts: 2}, oidc)
	write := func(expiresAt time.Time) {
		t.Helper()
		// As written before the client registration was kept.
		content := fmt.Sprintf(`{"accessToken": %q, "tokenType": "Bearer", "expiresAt": %q, "refreshToken": %q, "startUrl": %q, "region": "us-east-1"}`,
			testToken, expiresAt.Format(time.RFC3339Nano), fakeRefreshToken, testStartURL)
		if err := os.WriteFile(filepath.Join(client.storage.tokensDir(), hashStartUrl(testStartURL)+".json"), []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	write(time.Now().Add(2 * time.Minute))
	if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.AccessToken != testToken {
		t.Errorf("err = %v", err)
	}
	if status := statusOf(t, client); !status.IsLoggedIn || status.Renewable {
		t.Errorf("status = %+v", status)
	}

	write(time.Now().Add(-time.Minute))
	if _, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1"); err == nil || err.Error() != "token expired, please login again" {
		t.Errorf("err = %v", err)
	}
	if status := statusOf(t, client); status.IsLoggedIn || status.Renewable || status.SessionEnded {
		t.Errorf("status = %+v", status)
	}
	if oidc.calls() != 0 {
		t.Errorf("%d renewals", oidc.calls())
	}
}

// Whatever AWS answers to the old refresh token, the newer sign-in counts.
func TestRenewalDoesNotOverwriteANewSignIn(t *testing.T) {
	for name, answer := range map[string]func(context.Context) (*ssooidc.CreateTokenOutput, error){
		"renewed": renewsTo("fake-renewed", ""),
		"refused": failsWith(&oidctypes.InvalidGrantException{}),
	} {
		t.Run(name, func(t *testing.T) {
			oidc := &renewingOIDC{}
			client := newRenewalClient(t, oidc, renewableToken(-time.Hour))
			signedIn := renewableToken(time.Hour)
			signedIn.AccessToken, signedIn.RefreshToken = "fake-second-sign-in", "fake-refresh-token-2"
			oidc.renew = func(ctx context.Context) (*ssooidc.CreateTokenOutput, error) {
				if err := client.storage.StoreToken(testStartURL, signedIn); err != nil {
					t.Error(err)
				}
				return answer(ctx)
			}
			token, err := client.validToken(context.Background(), testStartURL)
			if err != nil || token.AccessToken != signedIn.AccessToken || !reflect.DeepEqual(storedTestToken(t, client), signedIn) {
				t.Errorf("the new sign-in was lost (%v)", err)
			}
		})
	}
}

// The profiles of a session must not disappear from the files because its
// sign-in could not be renewed just now.
func TestGenerateBridgeConfigKeepsProfilesWhenARenewalFails(t *testing.T) {
	ctx := context.Background()
	oidc := &renewingOIDC{renew: failsWith(errors.New("dial tcp: fake network error"))}
	client := newRenewalClient(t, oidc, renewableToken(time.Hour))
	if _, _, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	if err := client.GenerateBridgeConfig(ctx); err != nil {
		t.Fatal(err)
	}
	profiles := func() int {
		content, err := os.ReadFile(filepath.Join(client.storage.awsDir(), "credentials"))
		if err != nil {
			t.Fatal(err)
		}
		return strings.Count(string(content), "aws_access_key_id = ")
	}

	for _, step := range []struct {
		renew func(context.Context) (*ssooidc.CreateTokenOutput, error)
		want  int
	}{{oidc.renew, 8}, {failsWith(&oidctypes.InvalidGrantException{}), 0}} {
		oidc.renew = step.renew
		if err := client.storage.StoreToken(testStartURL, renewableToken(-time.Hour)); err != nil {
			t.Fatal(err)
		}
		if err := client.GenerateBridgeConfig(ctx); err != nil {
			t.Fatal(err)
		}
		if got := profiles(); got != step.want {
			t.Errorf("%d profiles, want %d", got, step.want)
		}
	}
}

// A removed session must not leave its refresh token and client secret on
// disk, unless another session still signs in with the same start URL.
func TestDeleteSessionRemovesItsSignIn(t *testing.T) {
	client := newTestClient(t, nil, nil)
	for _, name := range []string{"first", "second"} {
		if err := client.storage.StoreSession(&SSOSession{Name: name, StartUrl: testStartURL, Region: "eu-west-1"}); err != nil {
			t.Fatal(err)
		}
	}

	if err := client.DeleteSession("first"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.storage.GetToken(testStartURL); err != nil {
		t.Fatalf("the sign-in is still used by another session, but: %v", err)
	}

	if err := client.DeleteSession("second"); err != nil {
		t.Fatal(err)
	}
	if _, err := client.storage.GetToken(testStartURL); err == nil {
		t.Fatal("the sign-in was kept after its last session was removed")
	}

	// Removing a session whose sign-in is already gone is not an error.
	if err := client.storage.StoreSession(&SSOSession{Name: "third", StartUrl: testStartURL, Region: "eu-west-1"}); err != nil {
		t.Fatal(err)
	}
	if err := client.DeleteSession("third"); err != nil {
		t.Fatal(err)
	}
}
