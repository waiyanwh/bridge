package k8s

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/aws"
)

// poolCluster is an API server that has one namespace and records the bearer
// tokens it is sent. It speaks TLS: client-go sends no credentials without.
type poolCluster struct {
	*httptest.Server
	mu     sync.Mutex
	tokens []string
}

func newPoolCluster(t *testing.T) *poolCluster {
	t.Helper()
	cluster := &poolCluster{}
	cluster.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cluster.mu.Lock()
		cluster.tokens = append(cluster.tokens, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		cluster.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"kind":"NamespaceList","apiVersion":"v1","items":[{"metadata":{"name":"default"}}]}`))
	}))
	t.Cleanup(cluster.Close)
	return cluster
}

func (c *poolCluster) seen() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]string(nil), c.tokens...)
}

func poolKubeconfig(t *testing.T, alpha, beta string) string {
	return writeTestKubeconfig(t, `
apiVersion: v1
kind: Config
current-context: alpha
clusters:
- {name: alpha-cluster, cluster: {server: "`+alpha+`", insecure-skip-tls-verify: true}}
- {name: beta-cluster, cluster: {server: "`+beta+`", insecure-skip-tls-verify: true}}
contexts:
- {name: beta, context: {cluster: beta-cluster, user: beta}}
- {name: alpha, context: {cluster: alpha-cluster, user: alpha}}
users:
- {name: alpha, user: {token: kubeconfig-token-alpha}}
- {name: beta, user: {token: kubeconfig-token-beta}}
`)
}

type countingTransport struct {
	next  http.RoundTripper
	count func()
}

func (t countingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	t.count()
	return t.next.RoundTrip(r)
}

func readNamespaces(t *testing.T, pool *ContextPool, contextName string) error {
	t.Helper()
	service, err := pool.Service(contextName)
	if err != nil {
		return err
	}
	ctx := WithExpectedContext(context.Background(), contextName)
	client, err := service.GetClientset(ctx)
	if err != nil {
		return err
	}
	_, err = ListNamespaceNames(ctx, client)
	return err
}

func TestContextPoolKeepsContextsApart(t *testing.T) {
	alpha, beta := newPoolCluster(t), newPoolCluster(t)
	path := poolKubeconfig(t, alpha.URL, beta.URL)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)

	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	var wrapped sync.Map
	requests := func() (n int) { wrapped.Range(func(_, _ any) bool { n++; return true }); return n }
	pool, err := newContextPool(managerOptions{
		kubeconfigPath: path, lookupMapping: mappingsFor("alpha"), generateToken: tokens.generate, now: clock.Now,
	}, func(next http.RoundTripper) http.RoundTripper {
		return countingTransport{next, func() { wrapped.Store(new(int), true) }}
	})
	if err != nil {
		t.Fatal(err)
	}

	contexts, err := pool.Contexts()
	want := []ContextSummary{{"alpha", "alpha-cluster", true}, {"beta", "beta-cluster", false}}
	if err != nil || len(contexts) != 2 || contexts[0] != want[0] || contexts[1] != want[1] {
		t.Errorf("contexts = %+v, %v", contexts, err)
	}
	if tokens.Calls() != 0 {
		t.Error("listing the contexts signed in")
	}

	// Both at the same time: each request goes to its own cluster and identity.
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := readNamespaces(t, pool, []string{"alpha", "beta"}[i%2]); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	for _, token := range alpha.seen() {
		if token != "fake-token-1" {
			t.Errorf("alpha got %q, want the token of the mapped role", token)
		}
	}
	for _, token := range beta.seen() {
		if token != "kubeconfig-token-beta" {
			t.Errorf("beta got %q, want the token of the kubeconfig", token)
		}
	}
	if len(alpha.seen()) != 20 || len(beta.seen()) != 20 || tokens.Calls() != 1 {
		t.Errorf("%d and %d requests, %d sign-ins", len(alpha.seen()), len(beta.seen()), tokens.Calls())
	}

	// A renewed connection has the wrapper too.
	clock.Advance(time.Hour)
	if err := readNamespaces(t, pool, "alpha"); err != nil {
		t.Fatal(err)
	}
	if got := alpha.seen(); got[len(got)-1] != "fake-token-2" {
		t.Errorf("last token = %q, want a renewed one", got[len(got)-1])
	}
	if requests() != 41 {
		t.Errorf("%d of 41 requests went through the wrapper", requests())
	}

	after, err := os.ReadFile(path)
	if err != nil || string(after) != string(before) {
		t.Error("the kubeconfig was changed")
	}
	if now, _ := os.Stat(path); !now.ModTime().Equal(info.ModTime()) {
		t.Error("the kubeconfig was written")
	}
}

func TestContextPoolFollowsChanges(t *testing.T) {
	cluster := newPoolCluster(t)
	path := poolKubeconfig(t, cluster.URL, cluster.URL)
	clock := newFakeClock()
	var mu sync.Mutex
	role, mappingErr := "", error(nil)
	pool, err := newContextPool(managerOptions{
		kubeconfigPath: path, now: clock.Now,
		lookupMapping: func(name string) (*aws.ContextMapping, error) {
			mu.Lock()
			defer mu.Unlock()
			if mappingErr != nil {
				return nil, mappingErr
			}
			if role == "" {
				return nil, aws.ErrContextMappingNotFound
			}
			return &aws.ContextMapping{ContextName: name, RoleName: role}, nil
		},
		generateToken: func(_ context.Context, mapping *aws.ContextMapping, _ string) (string, time.Time, error) {
			return "token-of-" + mapping.RoleName, clock.Now().Add(14 * time.Minute), nil
		},
	}, func(next http.RoundTripper) http.RoundTripper { return next })
	if err != nil {
		t.Fatal(err)
	}
	set := func(newRole string, err error) { mu.Lock(); role, mappingErr = newRole, err; mu.Unlock() }

	for _, step := range []struct{ role, want string }{
		{"", "kubeconfig-token-alpha"}, {"ReadOnly", "token-of-ReadOnly"}, {"Admin", "token-of-Admin"}, {"", "kubeconfig-token-alpha"},
	} {
		set(step.role, nil)
		if err := readNamespaces(t, pool, "alpha"); err != nil {
			t.Fatal(err)
		}
		if got := cluster.seen(); got[len(got)-1] != step.want {
			t.Errorf("role %q: token = %q, want %q", step.role, got[len(got)-1], step.want)
		}
	}

	// Unreadable mappings must not mean the identity of the kubeconfig.
	requests := len(cluster.seen())
	set("", errors.New("mappings are broken"))
	if err := readNamespaces(t, pool, "alpha"); err == nil || len(cluster.seen()) != requests {
		t.Errorf("err = %v, %d new requests", err, len(cluster.seen())-requests)
	}
	set("", nil)

	if err := readNamespaces(t, pool, "gamma"); !errors.Is(err, ErrUnknownContext) {
		t.Errorf("err = %v", err)
	}
	if err := readNamespaces(t, pool, ""); !errors.Is(err, ErrUnknownContext) {
		t.Errorf("err = %v", err)
	}
	content, _ := os.ReadFile(path)
	if err := os.WriteFile(path, []byte(strings.ReplaceAll(string(content), "name: alpha,", "name: gamma,")), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := readNamespaces(t, pool, "alpha"); !errors.Is(err, ErrUnknownContext) {
		t.Errorf("a context that was removed: err = %v", err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := readNamespaces(t, pool, "beta"); !errors.Is(err, ErrKubeconfig) {
		t.Errorf("err = %v", err)
	}
}

func TestContextPoolNeedsAWrapper(t *testing.T) {
	if _, err := NewContextPool(nil); err == nil {
		t.Error("a pool without a wrapper was made")
	}
}
