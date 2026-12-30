package aws

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/ssooidc"
	"github.com/waiyan/bridge/internal/filelock"
)

// asOtherProcess returns a client for the same files that shares nothing else
// with client. Renewals within a process are told apart by the storage path, so
// another spelling of it stands for another process.
func asOtherProcess(client *SSOClient, oidc oidcAPI) *SSOClient {
	other := *client
	other.storage = NewStorageAt(client.storage.basePath + string(os.PathSeparator) + ".")
	other.newOIDCAPI = func(context.Context, string) (oidcAPI, error) { return oidc, nil }
	return &other
}

func holdRenewalLock(t *testing.T, client *SSOClient) (path string, release func()) {
	t.Helper()
	path = client.storage.renewalLockPath(testStartURL)
	release, err := filelock.Acquire(context.Background(), path, renewalLockStaleAfter)
	if err != nil {
		t.Fatal(err)
	}
	return path, release
}

func TestAnotherProcessUsesTheRenewedToken(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	firstOIDC := &renewingOIDC{renew: func(ctx context.Context) (*ssooidc.CreateTokenOutput, error) {
		close(started)
		<-finish
		return renewsTo("fake-renewed", "fake-refresh-token-2")(ctx)
	}}
	secondOIDC := &renewingOIDC{renew: renewsTo("fake-renewed-twice", "")}
	first := newRenewalClient(t, firstOIDC, renewableToken(-time.Hour))
	second := asOtherProcess(first, secondOIDC)

	var wg sync.WaitGroup
	renew := func(client *SSOClient) {
		defer wg.Done()
		if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.AccessToken != "fake-renewed" || token.RefreshToken != "fake-refresh-token-2" {
			t.Errorf("err = %v, or not the token of the first process", err)
		}
	}
	wg.Add(2)
	go renew(first)
	<-started
	go renew(second)

	// While AWS is being asked, the lock is there and says nothing secret.
	content, err := os.ReadFile(first.storage.renewalLockPath(testStartURL))
	if err != nil || len(content) == 0 {
		t.Errorf("content = %q, err = %v", content, err)
	}
	assertNoSecrets(t, string(content))
	time.Sleep(50 * time.Millisecond)
	close(finish)
	wg.Wait()

	if firstOIDC.calls() != 1 || secondOIDC.calls() != 0 {
		t.Errorf("%d and %d calls to AWS, want 1 and 0", firstOIDC.calls(), secondOIDC.calls())
	}
	files, err := filepath.Glob(filepath.Join(first.storage.tokensDir(), "*.lock*"))
	if err != nil || len(files) != 0 {
		t.Errorf("left behind: %v, %v", files, err)
	}
}

func TestRenewalTakesOverAStaleLock(t *testing.T) {
	oidc := &renewingOIDC{renew: renewsTo("fake-renewed", "")}
	client := newRenewalClient(t, oidc, renewableToken(-time.Hour))
	path, _ := holdRenewalLock(t, client) // and never released: the process was killed
	old := time.Now().Add(-2 * renewalLockStaleAfter)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if token, err := client.validToken(context.Background(), testStartURL); err != nil || token.AccessToken != "fake-renewed" || time.Since(start) > renewalLockWait/2 {
		t.Errorf("err = %v after %v", err, time.Since(start))
	}
}

func TestRenewalWithoutTheLock(t *testing.T) {
	wait := renewalLockWait
	renewalLockWait = 300 * time.Millisecond
	defer func() { renewalLockWait = wait }()
	for name, test := range map[string]struct {
		left time.Duration
		// renewed is stored by the holder, which then does not release the lock.
		renewed bool
		want    string
	}{
		"access token still good":      {left: 2 * time.Minute, want: testToken},
		"access token expired":         {left: -time.Hour},
		"the holder renewed the token": {left: -time.Hour, renewed: true, want: "fake-of-holder"},
	} {
		t.Run(name, func(t *testing.T) {
			oidc := &renewingOIDC{renew: renewsTo("fake-renewed", "")}
			client := newRenewalClient(t, oidc, renewableToken(test.left))
			_, release := holdRenewalLock(t, client)
			defer release()
			if test.renewed {
				time.AfterFunc(100*time.Millisecond, func() {
					token := renewableToken(time.Hour)
					token.AccessToken = "fake-of-holder"
					if err := client.storage.StoreToken(testStartURL, token); err != nil {
						t.Error(err)
					}
				})
			}
			token, err := client.renewToken(context.Background(), testStartURL)
			if oidc.calls() != 0 {
				t.Errorf("%d calls to AWS without the lock", oidc.calls())
			}
			if test.want != "" {
				if err != nil || token.AccessToken != test.want {
					t.Errorf("err = %v, or not the token %q", err, test.want)
				}
				return
			}
			if !errors.Is(err, ErrRenewalFailed) || errors.Is(err, ErrSignInRequired) {
				t.Fatalf("err = %v", err)
			}
			if want := "the AWS sign-in could not be renewed just now: Another Bridge process is renewing it. Try again in a moment."; err.Error() != want {
				t.Errorf("err = %q", err)
			}
			if status := statusOf(t, client); !status.IsLoggedIn || !status.Renewable {
				t.Errorf("status = %+v", status)
			}
		})
	}
}

func TestWaitForRenewals(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	oidc := &renewingOIDC{renew: func(ctx context.Context) (*ssooidc.CreateTokenOutput, error) {
		close(started)
		<-finish
		return renewsTo("fake-renewed", "fake-refresh-token-2")(ctx)
	}}
	client := newRenewalClient(t, oidc, renewableToken(-time.Hour))
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _, _ = client.validToken(ctx, testStartURL) }()
	<-started
	cancel()

	short, stop := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer stop()
	WaitForRenewals(short)
	if storedTestToken(t, client).AccessToken != testToken {
		t.Fatal("renewed too early for this test")
	}
	time.AfterFunc(20*time.Millisecond, func() { close(finish) })
	WaitForRenewals(context.Background())
	if storedTestToken(t, client).RefreshToken != "fake-refresh-token-2" {
		t.Error("returned before the new refresh token was stored")
	}
}
