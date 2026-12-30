package k8s

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/aws"
)

// testKubeconfig describes fake clusters only. Nothing listens on the server
// addresses and no test sends a request to them.
const testKubeconfig = `apiVersion: v1
kind: Config
current-context: alpha
clusters:
- name: alpha-cluster
  cluster:
    server: https://127.0.0.1:1
- name: beta-cluster
  cluster:
    server: https://127.0.0.1:2
- name: broken-ca-cluster
  cluster:
    server: https://127.0.0.1:3
    certificate-authority: /nonexistent/bridge-test/ca.crt
contexts:
- name: alpha
  context:
    cluster: alpha-cluster
    user: alpha-user
- name: beta
  context:
    cluster: beta-cluster
    user: beta-user
- name: broken-cluster
  context:
    cluster: broken-ca-cluster
    user: alpha-user
- name: broken-exec
  context:
    cluster: beta-cluster
    user: broken-exec-user
users:
- name: alpha-user
  user: {}
- name: beta-user
  user: {}
- name: broken-exec-user
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v0
      command: bridge-test-plugin-that-does-not-exist
      interactiveMode: Never
`

const (
	alphaHost = "https://127.0.0.1:1"
	betaHost  = "https://127.0.0.1:2"
)

func writeTestKubeconfig(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "kubeconfig")
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatalf("write kubeconfig: %v", err)
	}
	return path
}

// fakeClock is a settable time source.
type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock() *fakeClock {
	return &fakeClock{now: time.Date(2030, 1, 1, 12, 0, 0, 0, time.UTC)}
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
}

// fakeTokens is a token generator that never talks to AWS.
type fakeTokens struct {
	clock *fakeClock

	mu      sync.Mutex
	calls   int
	failFor map[string]error // by context name
	block   chan struct{}    // when set, calls wait until it is closed
	entered chan struct{}    // receives once per call, before blocking
}

func newFakeTokens(clock *fakeClock) *fakeTokens {
	return &fakeTokens{clock: clock, failFor: map[string]error{}, entered: make(chan struct{}, 64)}
}

func (f *fakeTokens) generate(ctx context.Context, mapping *aws.ContextMapping, clusterName string) (string, time.Time, error) {
	f.mu.Lock()
	f.calls++
	n := f.calls
	err := f.failFor[mapping.ContextName]
	block := f.block
	f.mu.Unlock()

	select {
	case f.entered <- struct{}{}:
	default:
	}

	if block != nil {
		select {
		case <-block:
		case <-ctx.Done():
			return "", time.Time{}, ctx.Err()
		}
	}
	if err != nil {
		return "", time.Time{}, err
	}
	return fmt.Sprintf("fake-token-%d", n), f.clock.Now().Add(14 * time.Minute), nil
}

func (f *fakeTokens) Calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

func (f *fakeTokens) Fail(contextName string, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err == nil {
		delete(f.failFor, contextName)
		return
	}
	f.failFor[contextName] = err
}

func (f *fakeTokens) Block() (release func()) {
	ch := make(chan struct{})
	f.mu.Lock()
	f.block = ch
	f.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			f.mu.Lock()
			f.block = nil
			f.mu.Unlock()
			close(ch)
		})
	}
}

// mappingsFor returns a lookup that maps the given contexts to a fake role.
func mappingsFor(contexts ...string) mappingLookup {
	mapped := map[string]bool{}
	for _, name := range contexts {
		mapped[name] = true
	}
	return func(contextName string) (*aws.ContextMapping, error) {
		if !mapped[contextName] {
			return nil, fmt.Errorf("%w: %s", aws.ErrContextMappingNotFound, contextName)
		}
		return &aws.ContextMapping{
			ContextName: contextName,
			SessionName: "fake-session",
			AccountId:   "000000000000",
			RoleName:    "FakeRole",
			Region:      "us-east-1",
		}, nil
	}
}

type testManager struct {
	*ClientManager
	clock  *fakeClock
	tokens *fakeTokens
}

func newTestManager(t *testing.T, mapped ...string) *testManager {
	t.Helper()
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping:  mappingsFor(mapped...),
		generateToken:  tokens.generate,
		now:            clock.Now,
	})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}
	return &testManager{ClientManager: cm, clock: clock, tokens: tokens}
}

// waitForRefresh waits for a background token renewal, if one is running.
func waitForRefresh(t *testing.T, cm *ClientManager) {
	t.Helper()
	cm.flightMu.Lock()
	f := cm.refreshFlight
	cm.flightMu.Unlock()
	if f == nil {
		return
	}
	select {
	case <-f.done:
	case <-time.After(5 * time.Second):
		t.Fatal("token refresh did not finish")
	}
}

// managerView is everything a failed switch must leave untouched.
type managerView struct {
	context     string
	clientset   interface{}
	host        string
	bearerToken string
	nativeAuth  bool
	tokenExpiry time.Time
	current     string
}

func viewOf(t *testing.T, cm *ClientManager) managerView {
	t.Helper()
	active, err := cm.ActiveClient(context.Background())
	if err != nil {
		t.Fatalf("ActiveClient: %v", err)
	}
	contexts, err := cm.ListContexts()
	if err != nil {
		t.Fatalf("ListContexts: %v", err)
	}
	current := ""
	for _, c := range contexts {
		if c.IsCurrent {
			current += c.Name
		}
	}
	return managerView{
		context:     cm.GetCurrentContext(),
		clientset:   active.Clientset,
		host:        active.Config.Host,
		bearerToken: active.Config.BearerToken,
		nativeAuth:  cm.IsUsingNativeAuth(),
		tokenExpiry: cm.GetTokenExpiry(),
		current:     current,
	}
}

func TestNewClientManagerMissingKubeconfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "does-not-exist")
	_, err := newClientManager(managerOptions{kubeconfigPath: path})
	if err == nil {
		t.Fatal("expected an error for a missing kubeconfig")
	}
	if !strings.Contains(err.Error(), "kubeconfig not found at "+path) {
		t.Fatalf("error should name the missing path, got: %v", err)
	}
}

func TestNewClientManagerInvalidKubeconfig(t *testing.T) {
	path := writeTestKubeconfig(t, "this: [is not a kubeconfig")
	if _, err := newClientManager(managerOptions{kubeconfigPath: path}); err == nil {
		t.Fatal("expected an error for an unparsable kubeconfig")
	}
}

func TestNewClientManagerConnectsToCurrentContext(t *testing.T) {
	tm := newTestManager(t)

	view := viewOf(t, tm.ClientManager)
	if view.context != "alpha" || view.host != alphaHost || view.current != "alpha" {
		t.Fatalf("unexpected initial state: %+v", view)
	}
	if view.nativeAuth {
		t.Fatal("an unmapped context must not use native auth")
	}
	if tm.tokens.Calls() != 0 {
		t.Fatalf("token generator called %d times for an unmapped context", tm.tokens.Calls())
	}

	contextName, clusterName, server := tm.GetClusterInfo()
	if contextName != "alpha" || clusterName != "alpha-cluster" || server != alphaHost {
		t.Fatalf("GetClusterInfo = %q, %q, %q", contextName, clusterName, server)
	}
}

func TestListContextsIsSorted(t *testing.T) {
	tm := newTestManager(t)
	contexts, err := tm.ListContexts()
	if err != nil {
		t.Fatalf("ListContexts: %v", err)
	}
	var names []string
	for _, c := range contexts {
		names = append(names, c.Name)
	}
	want := []string{"alpha", "beta", "broken-cluster", "broken-exec"}
	if strings.Join(names, ",") != strings.Join(want, ",") {
		t.Fatalf("contexts = %v, want %v", names, want)
	}
}

func TestSwitchContextCommitsEverythingTogether(t *testing.T) {
	tm := newTestManager(t, "beta")
	var notified int32
	tm.SetOnContextChange(func() {
		// The callback runs after the commit and outside the manager's lock:
		// it can read the new state without deadlocking.
		if got := tm.GetCurrentContext(); got != "beta" {
			t.Errorf("callback saw context %q, want beta", got)
		}
		atomic.AddInt32(&notified, 1)
	})

	before := viewOf(t, tm.ClientManager)
	if err := tm.SwitchContext(context.Background(), "beta"); err != nil {
		t.Fatalf("SwitchContext: %v", err)
	}
	after := viewOf(t, tm.ClientManager)

	if after.context != "beta" || after.current != "beta" || after.host != betaHost {
		t.Fatalf("switch did not commit the new context: %+v", after)
	}
	if after.clientset == before.clientset {
		t.Fatal("clientset was not replaced")
	}
	if !after.nativeAuth || after.bearerToken != "fake-token-1" {
		t.Fatalf("mapped context should use the generated token: %+v", after)
	}
	if got := atomic.LoadInt32(&notified); got != 1 {
		t.Fatalf("onContextChange called %d times, want 1", got)
	}
}

func TestSwitchContextToSameContextDoesNotNotify(t *testing.T) {
	tm := newTestManager(t)
	var notified int32
	tm.SetOnContextChange(func() { atomic.AddInt32(&notified, 1) })

	if err := tm.SwitchContext(context.Background(), "alpha"); err != nil {
		t.Fatalf("SwitchContext: %v", err)
	}
	if got := atomic.LoadInt32(&notified); got != 0 {
		t.Fatalf("onContextChange called %d times for a reload of the active context", got)
	}
}

// A failed switch must leave the manager exactly as it was. Before the fix,
// currentContext was assigned before the new connection was built, so a
// failure left the manager reporting the new context while its client still
// pointed at the old cluster.
func TestSwitchContextFailureChangesNothing(t *testing.T) {
	tests := []struct {
		name       string
		target     string
		wantErrSub string
	}{
		{name: "unknown context", target: "does-not-exist", wantErrSub: "not found in kubeconfig"},
		{name: "cluster entry that cannot be loaded", target: "broken-cluster", wantErrSub: "broken-cluster"},
		{name: "exec plugin config that cannot be built", target: "broken-exec", wantErrSub: "broken-exec"},
		{name: "token generation fails", target: "beta", wantErrSub: "Bridge SSO Error"},
		{name: "empty name", target: "", wantErrSub: "required"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// alpha and beta are both mapped, so the cached token must
			// survive the failed switch as well.
			tm := newTestManager(t, "alpha", "beta")
			tm.tokens.Fail("beta", errors.New("fake SSO session expired"))

			var notified int32
			tm.SetOnContextChange(func() { atomic.AddInt32(&notified, 1) })

			before := viewOf(t, tm.ClientManager)
			if before.context != "alpha" || !before.nativeAuth || before.bearerToken == "" {
				t.Fatalf("unexpected starting state: %+v", before)
			}

			err := tm.SwitchContext(context.Background(), tt.target)
			if err == nil {
				t.Fatalf("SwitchContext(%q) succeeded, want an error", tt.target)
			}
			if !strings.Contains(err.Error(), tt.wantErrSub) {
				t.Fatalf("error %q does not mention %q", err, tt.wantErrSub)
			}

			after := viewOf(t, tm.ClientManager)
			if after != before {
				t.Fatalf("failed switch changed the manager:\nbefore: %+v\nafter:  %+v", before, after)
			}
			if got := atomic.LoadInt32(&notified); got != 0 {
				t.Fatalf("onContextChange called %d times for a failed switch", got)
			}

			contextName, clusterName, server := tm.GetClusterInfo()
			if contextName != "alpha" || clusterName != "alpha-cluster" || server != alphaHost {
				t.Fatalf("GetClusterInfo after failed switch = %q, %q, %q", contextName, clusterName, server)
			}
		})
	}
}

func TestSwitchContextCancelledRequestChangesNothing(t *testing.T) {
	tm := newTestManager(t, "beta")
	release := tm.tokens.Block()
	defer release()

	before := viewOf(t, tm.ClientManager)

	ctx, cancel := context.WithCancel(context.Background())
	errCh := make(chan error, 1)
	go func() { errCh <- tm.SwitchContext(ctx, "beta") }()

	<-tm.tokens.entered // the switch is now waiting for its token

	// Readers are not blocked while a switch is building its connection.
	done := make(chan struct{})
	go func() {
		defer close(done)
		if got := tm.GetCurrentContext(); got != "alpha" {
			t.Errorf("GetCurrentContext during switch = %q, want alpha", got)
		}
		if _, err := tm.GetClientset(context.Background()); err != nil {
			t.Errorf("GetClientset during switch: %v", err)
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("readers were blocked by an in-progress switch")
	}

	cancel()
	select {
	case err := <-errCh:
		if err == nil {
			t.Fatal("cancelled switch reported success")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("cancelled switch did not return")
	}

	if after := viewOf(t, tm.ClientManager); after != before {
		t.Fatalf("cancelled switch changed the manager:\nbefore: %+v\nafter:  %+v", before, after)
	}
}

// Startup with a failing connection keeps the old lazy behaviour: the manager
// is usable for listing and switching contexts and connects on first use.
func TestStartupFailureConnectsLazily(t *testing.T) {
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	tokens.Fail("alpha", errors.New("fake SSO session expired"))

	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping:  mappingsFor("alpha"),
		generateToken:  tokens.generate,
		now:            clock.Now,
	})
	if err != nil {
		t.Fatalf("a failed initial connection must not fail startup: %v", err)
	}

	if got := cm.GetCurrentContext(); got != "alpha" {
		t.Fatalf("current context = %q, want the kubeconfig's current-context", got)
	}
	contexts, err := cm.ListContexts()
	if err != nil || len(contexts) != 4 {
		t.Fatalf("ListContexts = %v, %v", contexts, err)
	}
	if _, _, server := cm.GetClusterInfo(); server != "" {
		t.Fatalf("server = %q before any connection", server)
	}

	if _, err := cm.GetClientset(context.Background()); err == nil {
		t.Fatal("GetClientset succeeded although the connection cannot be built")
	} else if !errors.Is(err, ErrClientNotReady) {
		t.Fatalf("error should be ErrClientNotReady, got: %v", err)
	}
	if _, err := cm.GetConfig(context.Background()); !errors.Is(err, ErrClientNotReady) {
		t.Fatalf("GetConfig error = %v, want ErrClientNotReady", err)
	}

	// Once the SSO session works again the next request connects.
	tokens.Fail("alpha", nil)
	clientset, err := cm.GetClientset(context.Background())
	if err != nil || clientset == nil {
		t.Fatalf("lazy connection failed: %v", err)
	}
	if got := viewOf(t, cm); got.context != "alpha" || got.host != alphaHost || !got.nativeAuth {
		t.Fatalf("unexpected state after lazy connection: %+v", got)
	}

	// A context that fails to connect at startup can still be switched away from.
	if err := cm.SwitchContext(context.Background(), "beta"); err != nil {
		t.Fatalf("SwitchContext: %v", err)
	}
}

func TestLazyConnectIsSingleFlight(t *testing.T) {
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	tokens.Fail("alpha", errors.New("fake SSO session expired"))

	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping:  mappingsFor("alpha"),
		generateToken:  tokens.generate,
		now:            clock.Now,
	})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}
	startupCalls := tokens.Calls()

	tokens.Fail("alpha", nil)
	release := tokens.Block()

	const callers = 8
	var wg sync.WaitGroup
	results := make([]interface{}, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			clientset, err := cm.GetClientset(context.Background())
			if err != nil {
				t.Errorf("GetClientset: %v", err)
				return
			}
			results[i] = clientset
		}(i)
	}

	<-tokens.entered
	time.Sleep(20 * time.Millisecond) // let the other callers join the flight
	release()
	wg.Wait()

	if got := tokens.Calls() - startupCalls; got != 1 {
		t.Fatalf("token generator called %d times for %d concurrent callers, want 1", got, callers)
	}
	for i := 1; i < callers; i++ {
		if results[i] != results[0] {
			t.Fatal("concurrent callers received different clientsets")
		}
	}
}

func TestTokenIsNotRefreshedWhileFresh(t *testing.T) {
	tm := newTestManager(t, "alpha")
	if tm.tokens.Calls() != 1 {
		t.Fatalf("startup generated %d tokens, want 1", tm.tokens.Calls())
	}

	tm.clock.Advance(11 * time.Minute) // 3 minutes left
	for i := 0; i < 5; i++ {
		if _, err := tm.GetClientset(context.Background()); err != nil {
			t.Fatalf("GetClientset: %v", err)
		}
		if _, err := tm.GetConfig(context.Background()); err != nil {
			t.Fatalf("GetConfig: %v", err)
		}
	}
	waitForRefresh(t, tm.ClientManager)

	if tm.tokens.Calls() != 1 {
		t.Fatalf("token generator called %d times, want no refresh outside the window", tm.tokens.Calls())
	}
}

// Before the fix nothing ever called RefreshTokenIfNeeded, so the token
// generated at connect time was used until the API server rejected it.
func TestTokenRefreshesInBackgroundInsideWindow(t *testing.T) {
	tm := newTestManager(t, "alpha")
	before := viewOf(t, tm.ClientManager)

	tm.clock.Advance(12*time.Minute + 30*time.Second) // 90 seconds left

	release := tm.tokens.Block()
	defer release()

	// The token still works, so the caller is served immediately with the
	// current connection while the renewal runs.
	done := make(chan interface{}, 1)
	go func() {
		clientset, err := tm.GetClientset(context.Background())
		if err != nil {
			t.Errorf("GetClientset: %v", err)
		}
		done <- clientset
	}()
	select {
	case clientset := <-done:
		if clientset != before.clientset {
			t.Fatal("expected the current clientset while the renewal is in flight")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("GetClientset blocked on a renewal although the token is still valid")
	}

	// More callers do not start more renewals.
	<-tm.tokens.entered
	for i := 0; i < 5; i++ {
		if _, err := tm.GetConfig(context.Background()); err != nil {
			t.Fatalf("GetConfig: %v", err)
		}
	}

	release()
	waitForRefresh(t, tm.ClientManager)

	after := viewOf(t, tm.ClientManager)
	if after.bearerToken != "fake-token-2" {
		t.Fatalf("bearer token = %q, want the renewed token", after.bearerToken)
	}
	if after.clientset == before.clientset {
		t.Fatal("clientset was not replaced by the renewal")
	}
	if !after.tokenExpiry.After(before.tokenExpiry) {
		t.Fatalf("token expiry did not move: %v -> %v", before.tokenExpiry, after.tokenExpiry)
	}
	if after.context != "alpha" || after.host != alphaHost {
		t.Fatalf("renewal changed the target: %+v", after)
	}
	if tm.tokens.Calls() != 2 {
		t.Fatalf("token generator called %d times, want 2 (connect + one renewal)", tm.tokens.Calls())
	}
}

func TestExpiredTokenRefreshIsSingleFlightAndBlocking(t *testing.T) {
	tm := newTestManager(t, "alpha")
	before := viewOf(t, tm.ClientManager)

	tm.clock.Advance(14 * time.Minute) // expired
	release := tm.tokens.Block()

	const callers = 8
	var wg sync.WaitGroup
	tokens := make([]string, callers)
	for i := 0; i < callers; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			config, err := tm.GetConfig(context.Background())
			if err != nil {
				t.Errorf("GetConfig: %v", err)
				return
			}
			tokens[i] = config.BearerToken
		}(i)
	}

	<-tm.tokens.entered
	time.Sleep(20 * time.Millisecond) // let the other callers join the flight
	release()
	wg.Wait()

	for i, token := range tokens {
		if token != "fake-token-2" {
			t.Fatalf("caller %d got token %q, want the renewed token (an expired token must never be handed out)", i, token)
		}
	}
	if tm.tokens.Calls() != 2 {
		t.Fatalf("token generator called %d times for %d concurrent callers, want 2 (connect + one renewal)", tm.tokens.Calls(), callers)
	}
	if after := viewOf(t, tm.ClientManager); after.clientset == before.clientset {
		t.Fatal("clientset was not replaced by the renewal")
	}
}

func TestExpiredTokenRefreshFailureIsAClearError(t *testing.T) {
	tm := newTestManager(t, "alpha")
	before := viewOf(t, tm.ClientManager)

	tm.clock.Advance(14 * time.Minute)
	tm.tokens.Fail("alpha", errors.New("fake: token expired, please login again"))

	_, err := tm.GetClientset(context.Background())
	if err == nil {
		t.Fatal("GetClientset returned a client with an expired token")
	}
	if !errors.Is(err, ErrClientNotReady) {
		t.Fatalf("error should be ErrClientNotReady, got: %v", err)
	}
	if !strings.Contains(err.Error(), "SSO session") {
		t.Fatalf("error should mention the SSO session, got: %v", err)
	}
	if _, err := tm.GetConfig(context.Background()); err == nil {
		t.Fatal("GetConfig returned a config with an expired token")
	}

	// Nothing was committed by the failed renewal.
	if got := tm.GetCurrentContext(); got != "alpha" {
		t.Fatalf("current context = %q", got)
	}
	if got := tm.GetTokenExpiry(); !got.Equal(before.tokenExpiry) {
		t.Fatalf("token expiry changed by a failed renewal: %v -> %v", before.tokenExpiry, got)
	}

	// After signing in again the next request recovers without a switch.
	tm.tokens.Fail("alpha", nil)
	config, err := tm.GetConfig(context.Background())
	if err != nil {
		t.Fatalf("GetConfig after recovery: %v", err)
	}
	if config.BearerToken == before.bearerToken || config.BearerToken == "" {
		t.Fatalf("bearer token = %q, want a renewed token", config.BearerToken)
	}
}

func TestRefreshFailureInsideWindowKeepsServingAndBacksOff(t *testing.T) {
	tm := newTestManager(t, "alpha")
	before := viewOf(t, tm.ClientManager)

	tm.clock.Advance(12*time.Minute + 30*time.Second) // 90 seconds left
	tm.tokens.Fail("alpha", errors.New("fake network error"))

	for i := 0; i < 5; i++ {
		clientset, err := tm.GetClientset(context.Background())
		if err != nil {
			t.Fatalf("GetClientset must keep working while the token is valid: %v", err)
		}
		if clientset != before.clientset {
			t.Fatal("expected the current clientset after a failed renewal")
		}
		waitForRefresh(t, tm.ClientManager)
	}
	if got := tm.tokens.Calls(); got != 2 {
		t.Fatalf("token generator called %d times, want 2 (connect + one failed renewal, then back-off)", got)
	}

	// After the back-off the renewal is retried and succeeds.
	tm.tokens.Fail("alpha", nil)
	tm.clock.Advance(refreshRetryInterval + time.Second)
	if _, err := tm.GetClientset(context.Background()); err != nil {
		t.Fatalf("GetClientset: %v", err)
	}
	waitForRefresh(t, tm.ClientManager)

	after := viewOf(t, tm.ClientManager)
	if after.bearerToken == before.bearerToken {
		t.Fatal("token was not renewed after the back-off")
	}
}

func TestRefreshNeverMutatesAHandedOutConfig(t *testing.T) {
	tm := newTestManager(t, "alpha")

	held, err := tm.ActiveClient(context.Background())
	if err != nil {
		t.Fatalf("ActiveClient: %v", err)
	}
	tm.mu.RLock()
	committed := tm.state.config
	tm.mu.RUnlock()

	tm.clock.Advance(14 * time.Minute)
	renewed, err := tm.ActiveClient(context.Background())
	if err != nil {
		t.Fatalf("ActiveClient: %v", err)
	}

	if renewed.Config.BearerToken != "fake-token-2" {
		t.Fatalf("renewed token = %q", renewed.Config.BearerToken)
	}
	if held.Config.BearerToken != "fake-token-1" || committed.BearerToken != "fake-token-1" {
		t.Fatalf("a config that was already handed out was modified in place: held=%q committed=%q",
			held.Config.BearerToken, committed.BearerToken)
	}

	// A caller cannot corrupt the manager through the config it receives.
	renewed.Config.Host = "https://tampered.invalid"
	renewed.Config.BearerToken = "tampered"
	again, err := tm.GetConfig(context.Background())
	if err != nil {
		t.Fatalf("GetConfig: %v", err)
	}
	if again.Host != alphaHost || again.BearerToken != "fake-token-2" {
		t.Fatalf("manager state was modified through a returned config: %+v", again)
	}
}

// A renewal that finishes after the user switched context must be discarded.
func TestRefreshResultIsDiscardedAfterContextSwitch(t *testing.T) {
	tm := newTestManager(t, "alpha")
	tm.clock.Advance(12*time.Minute + 30*time.Second)

	release := tm.tokens.Block()
	defer release()

	if _, err := tm.GetClientset(context.Background()); err != nil { // starts the background renewal
		t.Fatalf("GetClientset: %v", err)
	}
	<-tm.tokens.entered

	if err := tm.SwitchContext(context.Background(), "beta"); err != nil { // beta is not mapped
		t.Fatalf("SwitchContext: %v", err)
	}
	release()
	waitForRefresh(t, tm.ClientManager)

	view := viewOf(t, tm.ClientManager)
	if view.context != "beta" || view.host != betaHost || view.nativeAuth || view.bearerToken != "" {
		t.Fatalf("a stale renewal overwrote the switched context: %+v", view)
	}
}

func TestMappingReadErrorDoesNotFallBackToKubeconfigAuth(t *testing.T) {
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	lookupErr := errors.New("fake: mappings file is corrupt")

	var failLookup atomic.Bool
	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping: func(contextName string) (*aws.ContextMapping, error) {
			if failLookup.Load() {
				return nil, lookupErr
			}
			return nil, fmt.Errorf("%w: %s", aws.ErrContextMappingNotFound, contextName)
		},
		generateToken: tokens.generate,
		now:           clock.Now,
	})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}

	failLookup.Store(true)
	before := viewOf(t, cm)
	err = cm.SwitchContext(context.Background(), "beta")
	if err == nil || !errors.Is(err, lookupErr) {
		t.Fatalf("SwitchContext error = %v, want the mapping read error", err)
	}
	if after := viewOf(t, cm); after != before {
		t.Fatalf("failed switch changed the manager:\nbefore: %+v\nafter:  %+v", before, after)
	}
}

// Readers must always see a clientset, config and context name that belong
// together, whatever switches are running. Run with -race.
func TestConcurrentSwitchesAndReadsStayConsistent(t *testing.T) {
	tm := newTestManager(t, "beta")
	hostFor := map[string]string{"alpha": alphaHost, "beta": betaHost}

	var notified int32
	tm.SetOnContextChange(func() { atomic.AddInt32(&notified, 1) })

	stop := make(chan struct{})
	var wg sync.WaitGroup

	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				active, err := tm.ActiveClient(context.Background())
				if err != nil {
					t.Errorf("ActiveClient: %v", err)
					return
				}
				if active.Config.Host != hostFor[active.Context] {
					t.Errorf("mixed snapshot: context %q with host %q", active.Context, active.Config.Host)
					return
				}
				if (active.Context == "beta") != (active.Config.BearerToken != "") {
					t.Errorf("mixed snapshot: context %q with bearer token %q", active.Context, active.Config.BearerToken)
					return
				}
				tm.GetClusterInfo()
				tm.GetCurrentContext()
				tm.IsUsingNativeAuth()
				tm.GetTokenExpiry()
				if _, err := tm.ListContexts(); err != nil {
					t.Errorf("ListContexts: %v", err)
					return
				}
			}
		}()
	}

	targets := []string{"beta", "alpha", "broken-exec", "beta", "does-not-exist", "alpha"}
	for round := 0; round < 20; round++ {
		for _, target := range targets {
			_ = tm.SwitchContext(context.Background(), target)
		}
	}
	close(stop)
	wg.Wait()

	if got := tm.GetCurrentContext(); got != "alpha" {
		t.Fatalf("final context = %q, want alpha (the last successful switch)", got)
	}
	// Each round has three real changes: alpha->beta, beta->alpha, alpha->beta ... ->alpha.
	if got := atomic.LoadInt32(&notified); got == 0 {
		t.Fatal("onContextChange was never called")
	}
}

// lookups are the three ways to get a client from the manager.
var lookups = map[string]func(cm *ClientManager, ctx context.Context) error{
	"GetClientset": func(cm *ClientManager, ctx context.Context) error {
		clientset, err := cm.GetClientset(ctx)
		if err != nil && clientset != nil {
			return errors.New("a clientset was returned together with an error")
		}
		return err
	},
	"GetConfig": func(cm *ClientManager, ctx context.Context) error {
		config, err := cm.GetConfig(ctx)
		if err != nil && config != nil {
			return errors.New("a config was returned together with an error")
		}
		return err
	},
	"ActiveClient": func(cm *ClientManager, ctx context.Context) error {
		active, err := cm.ActiveClient(ctx)
		if err != nil && active.Clientset != nil {
			return errors.New("a client was returned together with an error")
		}
		return err
	},
}

func requireContextChanged(t *testing.T, err error, expected, current string) {
	t.Helper()
	if !errors.Is(err, ErrContextChanged) {
		t.Fatalf("error = %v, want ErrContextChanged", err)
	}
	var changed *ContextChangedError
	if !errors.As(err, &changed) || changed.Expected != expected || changed.Current != current {
		t.Fatalf("error = %#v, want expected %q and current %q", err, expected, current)
	}
}

// The user approved an operation on alpha. Its token has expired, so the
// lookup waits for a new one, and meanwhile the context is switched to beta.
// Before the fix the blocked caller was handed beta's client, and the scale,
// apply or revoke ran on the wrong cluster.
func TestExpiredTokenCallerIsRefusedAfterContextSwitch(t *testing.T) {
	for name, lookup := range lookups {
		for _, pinned := range []bool{true, false} {
			for _, renewalFails := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s pinned=%v renewalFails=%v", name, pinned, renewalFails), func(t *testing.T) {
					tm := newTestManager(t, "alpha")
					tm.clock.Advance(14 * time.Minute) // expired
					if renewalFails {
						tm.tokens.Fail("alpha", errors.New("fake SSO session expired"))
					}
					<-tm.tokens.entered // the token generated at startup
					release := tm.tokens.Block()
					defer release()

					ctx := context.Background()
					if pinned {
						ctx = WithExpectedContext(ctx, "alpha")
					}
					result := make(chan error, 1)
					go func() { result <- lookup(tm.ClientManager, ctx) }()
					<-tm.tokens.entered // the caller is now waiting for the renewal

					if err := tm.SwitchContext(context.Background(), "beta"); err != nil { // beta is not mapped
						t.Fatalf("SwitchContext: %v", err)
					}
					release()

					select {
					case err := <-result:
						requireContextChanged(t, err, "alpha", "beta")
					case <-time.After(5 * time.Second):
						t.Fatal("the blocked caller did not return")
					}

					// The switch itself is unaffected.
					if view := viewOf(t, tm.ClientManager); view.context != "beta" || view.host != betaHost {
						t.Fatalf("state after the switch: %+v", view)
					}
				})
			}
		}
	}
}

// The same for a caller that waits for the first connection.
func TestLazyConnectCallerIsRefusedAfterContextSwitch(t *testing.T) {
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	tokens.Fail("alpha", errors.New("fake SSO session expired"))
	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping:  mappingsFor("alpha"),
		generateToken:  tokens.generate,
		now:            clock.Now,
	})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}
	<-tokens.entered // the failed attempt at startup
	tokens.Fail("alpha", nil)
	release := tokens.Block()
	defer release()

	result := make(chan error, 1)
	go func() {
		_, err := cm.ActiveClient(context.Background())
		result <- err
	}()
	<-tokens.entered

	if err := cm.SwitchContext(context.Background(), "beta"); err != nil {
		t.Fatalf("SwitchContext: %v", err)
	}
	release()

	select {
	case err := <-result:
		requireContextChanged(t, err, "alpha", "beta")
	case <-time.After(5 * time.Second):
		t.Fatal("the blocked caller did not return")
	}
}

func TestLookupHonoursThePinnedContext(t *testing.T) {
	for name, lookup := range lookups {
		t.Run(name, func(t *testing.T) {
			tm := newTestManager(t)
			if err := lookup(tm.ClientManager, WithExpectedContext(context.Background(), "alpha")); err != nil {
				t.Fatalf("lookup for the active context: %v", err)
			}
			err := lookup(tm.ClientManager, WithExpectedContext(context.Background(), "beta"))
			requireContextChanged(t, err, "beta", "alpha")
		})
	}
}

// A request that is cancelled does not go on waiting for a renewal, and does
// not cancel it for the others.
func TestCancelledCallerStopsWaitingForRenewal(t *testing.T) {
	tm := newTestManager(t, "alpha")
	tm.clock.Advance(14 * time.Minute)
	<-tm.tokens.entered
	release := tm.tokens.Block()
	defer release()

	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, err := tm.GetClientset(ctx)
		result <- err
	}()
	<-tm.tokens.entered
	cancel()

	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a cancelled caller kept waiting")
	}

	release()
	config, err := tm.GetConfig(context.Background())
	if err != nil || config.BearerToken != "fake-token-2" {
		t.Fatalf("the renewal did not complete for other callers: %v", err)
	}
}

const secondKubeconfig = `apiVersion: v1
kind: Config
current-context: gamma
clusters:
- name: gamma-cluster
  cluster:
    server: https://127.0.0.1:4
- name: alpha-cluster
  cluster:
    server: https://127.0.0.1:5
contexts:
- name: gamma
  context:
    cluster: gamma-cluster
    user: gamma-user
users:
- name: gamma-user
  user: {}
`

// KUBECONFIG may be a list. Before the fix the whole list was taken for one
// file name and Bridge did not start.
func TestKubeconfigList(t *testing.T) {
	first := writeTestKubeconfig(t, testKubeconfig)
	second := writeTestKubeconfig(t, secondKubeconfig)
	missing := filepath.Join(t.TempDir(), "does-not-exist")
	list := func(paths ...string) string { return strings.Join(paths, string(filepath.ListSeparator)) }

	t.Setenv("KUBECONFIG", list(missing, first, "", second, first))
	cm, err := newClientManager(managerOptions{kubeconfigPath: os.Getenv("KUBECONFIG")})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}

	// The first file that sets a value wins, as with kubectl.
	if view := viewOf(t, cm); view.context != "alpha" || view.host != alphaHost {
		t.Fatalf("initial state = %+v, want alpha from the first file", view)
	}
	contexts, err := cm.ListContexts()
	if err != nil || len(contexts) != 5 {
		t.Fatalf("ListContexts = %v, %v; want the contexts of both files", contexts, err)
	}

	before, err := os.ReadFile(first)
	if err != nil {
		t.Fatal(err)
	}
	if err := cm.SwitchContext(context.Background(), "gamma"); err != nil {
		t.Fatalf("SwitchContext to a context of the second file: %v", err)
	}
	if view := viewOf(t, cm); view.context != "gamma" || view.host != "https://127.0.0.1:4" {
		t.Fatalf("state after the switch = %+v", view)
	}
	// Switching is a matter of this Bridge process; the files are not written.
	if after, err := os.ReadFile(first); err != nil || string(after) != string(before) {
		t.Fatalf("the kubeconfig was modified by a context switch (%v)", err)
	}

	_, err = newClientManager(managerOptions{kubeconfigPath: list(missing, missing+"-2")})
	if err == nil || !strings.Contains(err.Error(), "kubeconfig not found at "+list(missing, missing+"-2")) {
		t.Fatalf("error = %v, want one that names the missing files", err)
	}
}

// Only a session that ended needs a new sign-in. A renewal that failed just now
// works again by itself.
func TestTokenErrorSuggestsASignInOnlyWhenItHelps(t *testing.T) {
	for name, test := range map[string]struct {
		err  error
		want bool
	}{
		"session ended":  {aws.ErrSignInRequired, true},
		"renewal failed": {fmt.Errorf("wrapped: %w", aws.ErrRenewalFailed), false},
	} {
		t.Run(name, func(t *testing.T) {
			clock := newFakeClock()
			tokens := newFakeTokens(clock)
			tokens.Fail("alpha", test.err)
			cm, err := newClientManager(managerOptions{
				kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
				lookupMapping:  mappingsFor("alpha"),
				generateToken:  tokens.generate,
				now:            clock.Now,
			})
			if err != nil {
				t.Fatal(err)
			}
			_, err = cm.GetClientset(context.Background())
			if !errors.Is(err, ErrClientNotReady) || !errors.Is(err, test.err) || strings.Contains(err.Error(), "check your session expiry") != test.want {
				t.Errorf("err = %v", err)
			}
		})
	}
}
