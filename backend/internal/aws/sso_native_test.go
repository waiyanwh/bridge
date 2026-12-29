package aws

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/sso"
	ssotypes "github.com/aws/aws-sdk-go-v2/service/sso/types"
	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
	oidctypes "github.com/aws/aws-sdk-go-v2/service/ssooidc/types"
)

const (
	testStartURL = "https://sso.example.invalid/start"
	testToken    = "not-a-real-access-token"
)

// fakeSSO lists accounts "0".."n-1" with two roles each. Nothing reaches AWS.
type fakeSSO struct {
	accounts int
	listErr  error            // for the second page of accounts
	fail     map[string]error // by account ID
	delay    time.Duration
	onCall   func()

	running, peak atomic.Int32
}

func (f *fakeSSO) call(ctx context.Context) error {
	running := f.running.Add(1)
	defer f.running.Add(-1)
	for peak := f.peak.Load(); running > peak && !f.peak.CompareAndSwap(peak, running); peak = f.peak.Load() {
	}
	if f.onCall != nil {
		f.onCall()
	}
	return sleepContext(ctx, f.delay)
}

func (f *fakeSSO) ListAccounts(_ context.Context, in *sso.ListAccountsInput, _ ...func(*sso.Options)) (*sso.ListAccountsOutput, error) {
	// Two pages, to cover the pagination.
	page := &sso.ListAccountsOutput{}
	from, to := 0, f.accounts/2
	if in.NextToken != nil {
		if f.listErr != nil {
			return nil, f.listErr
		}
		from, to = f.accounts/2, f.accounts
	} else {
		page.NextToken = aws.String("page-2")
	}
	for i := from; i < to; i++ {
		page.AccountList = append(page.AccountList, ssotypes.AccountInfo{AccountId: aws.String(fmt.Sprint(i)), AccountName: aws.String(fmt.Sprintf("account %d", i))})
	}
	return page, nil
}

func (f *fakeSSO) ListAccountRoles(ctx context.Context, in *sso.ListAccountRolesInput, _ ...func(*sso.Options)) (*sso.ListAccountRolesOutput, error) {
	if err := f.call(ctx); err != nil {
		return nil, err
	}
	if err := f.fail[aws.ToString(in.AccountId)]; err != nil {
		return nil, err
	}
	return &sso.ListAccountRolesOutput{RoleList: []ssotypes.RoleInfo{{RoleName: aws.String("Admin")}, {RoleName: aws.String("ReadOnly")}}}, nil
}

func (f *fakeSSO) GetRoleCredentials(ctx context.Context, in *sso.GetRoleCredentialsInput, _ ...func(*sso.Options)) (*sso.GetRoleCredentialsOutput, error) {
	if err := f.call(ctx); err != nil {
		return nil, err
	}
	if err := f.fail[aws.ToString(in.AccountId)]; err != nil {
		return nil, err
	}
	return &sso.GetRoleCredentialsOutput{RoleCredentials: &ssotypes.RoleCredentials{
		AccessKeyId:     aws.String("fake-key-" + aws.ToString(in.AccountId) + "-" + aws.ToString(in.RoleName)),
		SecretAccessKey: aws.String("fake-secret"),
		SessionToken:    aws.String("fake-session"),
	}}, nil
}

// newTestClient is signed in, stores its files in a temporary directory and
// talks to the given fakes.
func newTestClient(t *testing.T, api ssoAPI, oidc oidcAPI) *SSOClient {
	t.Helper()
	client := &SSOClient{
		storage:    NewStorageAt(t.TempDir()),
		pending:    newPendingAuthorizations(),
		newSSOAPI:  func(context.Context, string) (ssoAPI, error) { return api, nil },
		newOIDCAPI: func(context.Context, string) (oidcAPI, error) { return oidc, nil },
	}
	if err := client.storage.StoreToken(testStartURL, &TokenResult{AccessToken: testToken, ExpiresAt: time.Now().Add(time.Hour), StartUrl: testStartURL}); err != nil {
		t.Fatal(err)
	}
	return client
}

func accountIDs(session *SSOSession) []string {
	ids := []string{}
	for _, account := range session.Accounts {
		ids = append(ids, account.AccountId)
	}
	return ids
}

func TestSyncSessionIsConcurrentBoundedAndOrdered(t *testing.T) {
	api := &fakeSSO{accounts: 40, delay: 5 * time.Millisecond}
	client := newTestClient(t, api, nil)
	session, failed, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1")
	if err != nil || len(failed) != 0 {
		t.Fatalf("failed = %v, err = %v", failed, err)
	}
	want := []string{}
	for i := range 40 {
		want = append(want, fmt.Sprint(i))
	}
	if got := accountIDs(session); !reflect.DeepEqual(got, want) {
		t.Errorf("accounts = %v, want the order AWS lists them in", got)
	}
	if peak := api.peak.Load(); peak < 2 || peak > maxConcurrentAWSCalls {
		t.Errorf("%d calls at a time, want 2 to %d", peak, maxConcurrentAWSCalls)
	}
}

// Before the fix the accounts that failed were dropped without a word.
func TestSyncSessionReturnsFailedAccounts(t *testing.T) {
	api := &fakeSSO{accounts: 6, fail: map[string]error{
		"1": &ssotypes.TooManyRequestsException{},
		"3": &ssotypes.ResourceNotFoundException{},
		"4": &ssotypes.InvalidRequestException{},
		"5": errors.New("dial tcp: " + testToken),
	}}
	client := newTestClient(t, api, nil)
	session, failed, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1")
	if err != nil {
		t.Fatal(err)
	}
	if got := accountIDs(session); !reflect.DeepEqual(got, []string{"0", "2"}) {
		t.Errorf("accounts = %v", got)
	}
	want := []FailedAccount{
		{AccountId: "1", AccountName: "account 1", Reason: "AWS is limiting requests at the moment."},
		{AccountId: "3", AccountName: "account 3", Reason: "AWS no longer lists this account for you."},
		{AccountId: "4", AccountName: "account 4", Reason: "AWS refused the request (InvalidRequestException)."},
		{AccountId: "5", AccountName: "account 5", Reason: "AWS could not be reached."},
	}
	if !reflect.DeepEqual(failed, want) {
		t.Errorf("failed = %+v, want %+v", failed, want)
	}
}

// genericAPIError is an AWS error the SDK has no type for.
type genericAPIError string

func (e genericAPIError) Error() string     { return string(e) + ": No access" }
func (e genericAPIError) ErrorCode() string { return string(e) }

func TestSyncSessionKeepsPreviousRoles(t *testing.T) {
	ctx := context.Background()
	stored := func(id string, roles ...string) AccountWithRoles {
		return AccountWithRoles{Account: Account{AccountId: id, AccountName: "account " + id}, Roles: roles}
	}
	setup := func(t *testing.T, api *fakeSSO, startURL string) (*SSOClient, *SSOSession) {
		t.Helper()
		client := newTestClient(t, api, nil)
		before := &SSOSession{Name: "corp", StartUrl: startURL, Region: "us-east-1", LastSynced: time.Unix(1000, 0).UTC(), Accounts: []AccountWithRoles{
			stored("0", "Old"), stored("1", "Old"), stored("2", "Old"), stored("3", "Old"), stored("4", "Old"),
		}}
		if err := client.storage.StoreSession(before); err != nil {
			t.Fatal(err)
		}
		return client, before
	}
	kept := func(failed []FailedAccount) map[string]bool {
		result := map[string]bool{}
		for _, account := range failed {
			result[account.AccountId] = account.PreviousRolesKept
		}
		return result
	}

	t.Run("some accounts failed", func(t *testing.T) {
		client, _ := setup(t, &fakeSSO{accounts: 6, fail: map[string]error{
			"1": &ssotypes.TooManyRequestsException{},
			"2": errors.New("dial tcp: fake network error"),
			"3": &ssotypes.ResourceNotFoundException{},
			"4": genericAPIError("ForbiddenException"),
			"5": &ssotypes.TooManyRequestsException{}, // new, so there is nothing to keep
		}}, testStartURL)
		session, failed, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1")
		if err != nil {
			t.Fatal(err)
		}
		if got, want := kept(failed), map[string]bool{"1": true, "2": true, "3": false, "4": false, "5": false}; !reflect.DeepEqual(got, want) {
			t.Errorf("previous roles kept = %v, want %v", got, want)
		}
		want := []AccountWithRoles{stored("0", "Admin", "ReadOnly"), stored("1", "Old"), stored("2", "Old")}
		after, err := client.GetSession("corp")
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(session.Accounts, want) || !reflect.DeepEqual(after.Accounts, want) {
			t.Errorf("returned %+v, stored %+v, want %+v", session.Accounts, after.Accounts, want)
		}
	})

	t.Run("every account failed", func(t *testing.T) {
		client, before := setup(t, &fakeSSO{accounts: 2, fail: map[string]error{
			"0": &ssotypes.TooManyRequestsException{}, "1": &ssotypes.ResourceNotFoundException{},
		}}, testStartURL)
		session, failed, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1")
		if err != nil {
			t.Fatal(err)
		}
		if got, want := kept(failed), map[string]bool{"0": true, "1": true}; !reflect.DeepEqual(got, want) {
			t.Errorf("previous roles kept = %v, want %v", got, want)
		}
		if after, err := client.GetSession("corp"); err != nil || !reflect.DeepEqual(after, before) || !reflect.DeepEqual(session, before) {
			t.Errorf("returned %+v, stored %+v (%v), want %+v", session, after, err, before)
		}
	})

	t.Run("the accounts could not be listed", func(t *testing.T) {
		client, before := setup(t, &fakeSSO{accounts: 4, listErr: &ssotypes.TooManyRequestsException{}}, testStartURL)
		if _, _, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1"); err == nil {
			t.Fatal("no error")
		}
		if after, err := client.GetSession("corp"); err != nil || !reflect.DeepEqual(after, before) {
			t.Errorf("stored %+v (%v), want %+v", after, err, before)
		}
	})

	t.Run("the name belonged to another start URL", func(t *testing.T) {
		client, _ := setup(t, &fakeSSO{accounts: 2, fail: map[string]error{"1": &ssotypes.TooManyRequestsException{}}}, "https://other.example.invalid/start")
		session, failed, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1")
		if err != nil || len(failed) != 1 || failed[0].PreviousRolesKept {
			t.Fatalf("failed = %+v, err = %v", failed, err)
		}
		if got := accountIDs(session); !reflect.DeepEqual(got, []string{"0"}) {
			t.Errorf("accounts = %v", got)
		}
	})
}

func TestSyncSessionStoresNothingWhenItIsCutShort(t *testing.T) {
	t.Run("the sign-in ended", func(t *testing.T) {
		client := newTestClient(t, &fakeSSO{accounts: 4, fail: map[string]error{"2": &ssotypes.UnauthorizedException{}}}, nil)
		_, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1")
		// The handler recognises this text and asks for a new sign-in.
		if err == nil || !strings.Contains(err.Error(), "UnauthorizedException") {
			t.Fatalf("err = %v", err)
		}
		if _, err := client.GetSession("corp"); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("a session was stored: %v", err)
		}
	})
	t.Run("the request was cancelled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		client := newTestClient(t, &fakeSSO{accounts: 40, delay: time.Minute, onCall: cancel}, nil)
		if _, _, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1"); !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v", err)
		}
		if _, err := client.GetSession("corp"); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("a session was stored: %v", err)
		}
	})
}

func TestGenerateBridgeConfig(t *testing.T) {
	api := &fakeSSO{accounts: 12, delay: 2 * time.Millisecond, fail: map[string]error{}}
	client := newTestClient(t, api, nil)
	if _, _, err := client.SyncSession(context.Background(), "corp", testStartURL, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	api.fail["3"] = &ssotypes.TooManyRequestsException{}
	api.peak.Store(0)
	if err := client.GenerateBridgeConfig(context.Background()); err != nil {
		t.Fatal(err)
	}
	if peak := api.peak.Load(); peak < 2 || peak > maxConcurrentAWSCalls {
		t.Errorf("%d calls at a time, want 2 to %d", peak, maxConcurrentAWSCalls)
	}

	path := filepath.Join(client.storage.awsDir(), "credentials")
	credentials, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var got, want []string
	for _, line := range strings.Split(string(credentials), "\n") {
		if key, found := strings.CutPrefix(line, "aws_access_key_id = "); found {
			got = append(got, key)
		}
	}
	for i := range 12 {
		if i != 3 {
			want = append(want, fmt.Sprintf("fake-key-%d-Admin", i), fmt.Sprintf("fake-key-%d-ReadOnly", i))
		}
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("profiles = %v, want %v", got, want)
	}

	// A cancelled request leaves the files alone.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := client.GenerateBridgeConfig(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
	if after, _ := os.ReadFile(path); string(after) != string(credentials) {
		t.Error("a cancelled request rewrote the credentials")
	}
}

// The profiles of an account must not disappear from the files because AWS
// could not issue its credentials just now.
func TestGenerateBridgeConfigKeepsProfilesOfTransientFailures(t *testing.T) {
	ctx := context.Background()
	api := &fakeSSO{accounts: 4, fail: map[string]error{}}
	client := newTestClient(t, api, nil)
	if _, _, err := client.SyncSession(ctx, "corp", testStartURL, "us-east-1"); err != nil {
		t.Fatal(err)
	}
	if err := client.GenerateBridgeConfig(ctx); err != nil {
		t.Fatal(err)
	}

	api.fail["1"] = &ssotypes.TooManyRequestsException{}
	api.fail["2"] = genericAPIError("ForbiddenException")
	for range 2 { // a kept profile can be kept again, and only once
		if err := client.GenerateBridgeConfig(ctx); err != nil {
			t.Fatal(err)
		}
	}
	for file, header := range map[string]string{"config": "[profile bridge-account-%d-%s]\n", "credentials": "[bridge-account-%d-%s]\naws_access_key_id = fake-key-"} {
		content, err := os.ReadFile(filepath.Join(client.storage.awsDir(), file))
		if err != nil {
			t.Fatal(err)
		}
		for account, want := range []int{1, 1, 0, 1} {
			for _, role := range []string{"admin", "readonly"} {
				if got := strings.Count(string(content), fmt.Sprintf(header, account, role)); got != want {
					t.Errorf("%s has account %d, role %s %d times, want %d", file, account, role, got, want)
				}
			}
		}
	}
}

type fakeOIDC struct {
	created []*ssooidc.CreateTokenInput
	err     error
}

func (f *fakeOIDC) RegisterClient(context.Context, *ssooidc.RegisterClientInput, ...func(*ssooidc.Options)) (*ssooidc.RegisterClientOutput, error) {
	return &ssooidc.RegisterClientOutput{ClientId: aws.String("fake-client"), ClientSecret: aws.String("fake-client-secret")}, nil
}

func (f *fakeOIDC) StartDeviceAuthorization(context.Context, *ssooidc.StartDeviceAuthorizationInput, ...func(*ssooidc.Options)) (*ssooidc.StartDeviceAuthorizationOutput, error) {
	return &ssooidc.StartDeviceAuthorizationOutput{DeviceCode: aws.String("fake-device-code"), UserCode: aws.String("FAKE-CODE"), ExpiresIn: 600, Interval: 1}, nil
}

func (f *fakeOIDC) CreateToken(_ context.Context, in *ssooidc.CreateTokenInput, _ ...func(*ssooidc.Options)) (*ssooidc.CreateTokenOutput, error) {
	f.created = append(f.created, in)
	if f.err != nil {
		return nil, f.err
	}
	return &ssooidc.CreateTokenOutput{AccessToken: aws.String("fake-new-token"), ExpiresIn: 3600}, nil
}

func TestDeviceAuthorizationKeepsItsSecrets(t *testing.T) {
	oidc := &fakeOIDC{}
	client := newTestClient(t, nil, oidc)
	started, err := client.StartDeviceAuthorization(context.Background(), testStartURL, "us-east-1")
	if err != nil {
		t.Fatal(err)
	}
	if text := fmt.Sprintf("%+v", started); strings.Contains(text, "fake-device-code") || strings.Contains(text, "fake-client") || started.ID == "" {
		t.Fatalf("started = %s", text)
	}
	if _, err := os.Stat(client.storage.pendingAuthDir()); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the authorization was written to disk: %v", err)
	}

	if _, err := client.CompleteDeviceAuthorization(context.Background(), started.ID); err != nil {
		t.Fatal(err)
	}
	if len(oidc.created) != 1 || aws.ToString(oidc.created[0].DeviceCode) != "fake-device-code" || aws.ToString(oidc.created[0].ClientSecret) != "fake-client-secret" {
		t.Errorf("requests = %+v", oidc.created)
	}
	if token, err := client.storage.GetToken(testStartURL); err != nil || token.AccessToken != "fake-new-token" || token.Region != "us-east-1" {
		t.Errorf("stored token = %+v, %v", token, err)
	}
	if _, err := client.CompleteDeviceAuthorization(context.Background(), started.ID); !errors.Is(err, ErrDeviceAuthorizationNotFound) {
		t.Errorf("second use: err = %v", err)
	}
}

// Before the fix this was reported as a successful sign-in.
func TestDeviceAuthorizationReportsATokenThatCannotBeSaved(t *testing.T) {
	client := newTestClient(t, nil, &fakeOIDC{})
	started, err := client.StartDeviceAuthorization(context.Background(), testStartURL, "us-east-1")
	if err != nil {
		t.Fatal(err)
	}
	// The data directory is below a file, so it cannot be created.
	file := filepath.Join(t.TempDir(), "private-home")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	client.storage = NewStorageAt(filepath.Join(file, "data"))

	result, err := client.CompleteDeviceAuthorization(context.Background(), started.ID)
	if result != nil || !errors.Is(err, ErrTokenNotStored) {
		t.Fatalf("result = %v, err = %v; want ErrTokenNotStored", result, err)
	}
	if text := err.Error(); strings.Contains(text, "fake-new-token") || strings.Contains(text, "private-home") {
		t.Errorf("the error shows the token or the path: %s", text)
	}
	if left := len(client.pending.entries); left != 0 {
		t.Errorf("%d authorizations left", left)
	}
}

func TestDeviceAuthorizationIsForgotten(t *testing.T) {
	oidc := &fakeOIDC{err: &oidctypes.AuthorizationPendingException{}}
	client := newTestClient(t, nil, oidc)
	now := time.Now()
	client.pending.now = func() time.Time { return now }
	start := func() string {
		t.Helper()
		started, err := client.StartDeviceAuthorization(context.Background(), testStartURL, "us-east-1")
		if err != nil {
			t.Fatal(err)
		}
		return started.ID
	}

	// Cancelled while waiting.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := client.CompleteDeviceAuthorization(ctx, start()); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("err = %v", err)
	}
	if left := len(client.pending.entries); left != 0 {
		t.Errorf("%d left after a cancelled wait", left)
	}

	// Never completed.
	id := start()
	now = now.Add(10 * time.Minute)
	if _, err := client.CompleteDeviceAuthorization(context.Background(), id); !errors.Is(err, ErrDeviceAuthorizationNotFound) {
		t.Errorf("expired: err = %v", err)
	}

	// Too many: the oldest goes.
	first := start()
	for range maxPendingAuthorizations {
		now = now.Add(time.Second)
		start()
	}
	if left := len(client.pending.entries); left != maxPendingAuthorizations {
		t.Errorf("%d remembered, want at most %d", left, maxPendingAuthorizations)
	}
	if _, ok := client.pending.take(first); ok {
		t.Error("the oldest was kept")
	}
}
