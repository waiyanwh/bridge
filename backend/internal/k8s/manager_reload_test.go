package k8s

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/aws"
)

// fakeMappings is a set of context mappings that can change while a manager
// uses it, as the stored ones do.
type fakeMappings struct {
	mu    sync.Mutex
	roles map[string]string // role name by context
}

func (f *fakeMappings) Set(contextName, role string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if role == "" {
		delete(f.roles, contextName)
		return
	}
	f.roles[contextName] = role
}

func (f *fakeMappings) lookup(contextName string) (*aws.ContextMapping, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	role, ok := f.roles[contextName]
	if !ok {
		return nil, fmt.Errorf("%w: %s", aws.ErrContextMappingNotFound, contextName)
	}
	return &aws.ContextMapping{ContextName: contextName, SessionName: "fake-session", AccountId: "000000000000", RoleName: role, Region: "us-east-1"}, nil
}

type reloadManager struct {
	*testManager
	mappings *fakeMappings
	notified atomic.Int32
}

// newReloadManager is connected to alpha, which has no mapping unless role is
// set. Tokens name the role they were made for: "<role>#<n>".
func newReloadManager(t *testing.T, role string) *reloadManager {
	t.Helper()
	clock := newFakeClock()
	tokens := newFakeTokens(clock)
	mappings := &fakeMappings{roles: map[string]string{}}
	mappings.Set("alpha", role)
	cm, err := newClientManager(managerOptions{
		kubeconfigPath: writeTestKubeconfig(t, testKubeconfig),
		lookupMapping:  mappings.lookup,
		generateToken: func(ctx context.Context, mapping *aws.ContextMapping, clusterName string) (string, time.Time, error) {
			token, expiry, err := tokens.generate(ctx, mapping, clusterName)
			if err != nil {
				return "", time.Time{}, err
			}
			return mapping.RoleName + strings.TrimPrefix(token, "fake-token"), expiry, nil
		},
		now: clock.Now,
	})
	if err != nil {
		t.Fatalf("newClientManager: %v", err)
	}
	rm := &reloadManager{testManager: &testManager{ClientManager: cm, clock: clock, tokens: tokens}, mappings: mappings}
	cm.SetOnContextChange(func() { rm.notified.Add(1) })
	return rm
}

func TestReloadActiveContextAppliesAChangedMapping(t *testing.T) {
	for _, tt := range []struct{ name, before, after, wantToken string }{
		{name: "mapped", after: "Admin", wantToken: "Admin-1"},
		{name: "mapped to another role", before: "Viewer", after: "Admin", wantToken: "Admin-2"},
		{name: "unmapped", before: "Admin", wantToken: ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rm := newReloadManager(t, tt.before)
			before := viewOf(t, rm.ClientManager)

			rm.mappings.Set("alpha", tt.after)
			reloaded, err := rm.ReloadActiveContext(context.Background(), "alpha")
			if err != nil || !reloaded {
				t.Fatalf("ReloadActiveContext = %v, %v; want true", reloaded, err)
			}

			// A request pinned to the context is still for the right cluster.
			active, err := rm.ActiveClient(WithExpectedContext(context.Background(), "alpha"))
			if err != nil {
				t.Fatalf("ActiveClient: %v", err)
			}
			if active.Clientset == before.clientset || active.Config.BearerToken != tt.wantToken || active.Config.Host != alphaHost {
				t.Fatalf("client after the reload: token %q, host %q; want token %q", active.Config.BearerToken, active.Config.Host, tt.wantToken)
			}
			if rm.IsUsingNativeAuth() != (tt.after != "") || rm.GetTokenExpiry().IsZero() != (tt.after == "") {
				t.Fatal("the previous token is still recorded")
			}
			if got := rm.notified.Load(); got != 0 {
				t.Fatalf("a changed identity closed the streams of the same cluster (%d notifications)", got)
			}
		})
	}
}

// A mapping for another context changes nothing now, and applies when that
// context is switched to.
func TestReloadOfAnInactiveContextWaitsForTheSwitch(t *testing.T) {
	rm := newReloadManager(t, "")
	before := viewOf(t, rm.ClientManager)

	rm.mappings.Set("beta", "Admin")
	reloaded, err := rm.ReloadActiveContext(context.Background(), "beta")
	if err != nil || reloaded {
		t.Fatalf("ReloadActiveContext = %v, %v; want false and no error", reloaded, err)
	}
	if after := viewOf(t, rm.ClientManager); after != before || rm.tokens.Calls() != 0 {
		t.Fatalf("the active connection was touched (%d tokens):\nbefore: %+v\nafter:  %+v", rm.tokens.Calls(), before, after)
	}

	if err := rm.SwitchContext(context.Background(), "beta"); err != nil {
		t.Fatalf("SwitchContext: %v", err)
	}
	if view := viewOf(t, rm.ClientManager); view.context != "beta" || view.bearerToken != "Admin-1" {
		t.Fatalf("the switch did not pick the mapping up: %+v", view)
	}
}

func TestFailedReloadKeepsThePreviousConnection(t *testing.T) {
	for _, role := range []string{"", "Viewer"} {
		rm := newReloadManager(t, role)
		before := viewOf(t, rm.ClientManager)

		rm.mappings.Set("alpha", "Admin")
		sessionErr := errors.New("fake SSO session expired")
		rm.tokens.Fail("alpha", sessionErr)
		reloaded, err := rm.ReloadActiveContext(context.Background(), "alpha")
		if reloaded || !errors.Is(err, sessionErr) {
			t.Fatalf("ReloadActiveContext = %v, %v; want the token error", reloaded, err)
		}
		if after := viewOf(t, rm.ClientManager); after != before {
			t.Fatalf("a failed reload changed the manager:\nbefore: %+v\nafter:  %+v", before, after)
		}

		rm.tokens.Fail("alpha", nil)
		if reloaded, err := rm.ReloadActiveContext(context.Background(), "alpha"); err != nil || !reloaded {
			t.Fatalf("second ReloadActiveContext = %v, %v; want true", reloaded, err)
		}
		if view := viewOf(t, rm.ClientManager); !strings.HasPrefix(view.bearerToken, "Admin-") {
			t.Fatalf("token after the second reload = %q", view.bearerToken)
		}
	}
}

// A renewal for the previous identity that is still running must neither
// replace the new connection nor fail the requests that wait for it.
func TestReloadSupersedesARunningRenewal(t *testing.T) {
	for _, renewalErr := range []error{nil, errors.New("fake: the previous role is gone")} {
		rm := newReloadManager(t, "Viewer")
		<-rm.tokens.entered
		rm.clock.Advance(20 * time.Minute) // expired: callers wait for the renewal

		rm.tokens.Fail("alpha", renewalErr)
		release := rm.tokens.Block()
		defer release()
		type result struct {
			active ActiveClient
			err    error
		}
		waiting := make(chan result, 1)
		go func() {
			active, err := rm.ActiveClient(WithExpectedContext(context.Background(), "alpha"))
			waiting <- result{active, err}
		}()
		<-rm.tokens.entered

		rm.mappings.Set("alpha", "") // needs no token, so it is not blocked
		if reloaded, err := rm.ReloadActiveContext(context.Background(), "alpha"); err != nil || !reloaded {
			t.Fatalf("ReloadActiveContext = %v, %v; want true", reloaded, err)
		}
		release()

		got := <-waiting
		if got.err != nil || got.active.Config.BearerToken != "" {
			t.Fatalf("the waiting request got token %q, %v; want the new connection", got.active.Config.BearerToken, got.err)
		}
		if view := viewOf(t, rm.ClientManager); view.bearerToken != "" || view.nativeAuth {
			t.Fatalf("the renewal brought the previous identity back: %+v", view)
		}
	}
}

// Reloads never move the active context, whatever is switched meanwhile, and
// readers never see a mixed connection. Run with -race.
func TestConcurrentReloadsSwitchesAndReads(t *testing.T) {
	rm := newReloadManager(t, "")
	hostFor := map[string]string{"alpha": alphaHost, "beta": betaHost}

	stop := make(chan struct{})
	var readers, writers sync.WaitGroup
	for i := 0; i < 4; i++ {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				active, err := rm.ActiveClient(context.Background())
				if err != nil && !errors.Is(err, ErrContextChanged) {
					t.Errorf("ActiveClient: %v", err)
					return
				}
				if err == nil && active.Config.Host != hostFor[active.Context] {
					t.Errorf("mixed snapshot: context %q with host %q", active.Context, active.Config.Host)
					return
				}
			}
		}()
	}
	for i := 0; i < 2; i++ {
		writers.Add(1)
		go func() {
			defer writers.Done()
			for n := 0; n < 40; n++ {
				rm.mappings.Set("alpha", []string{"", "Admin"}[n%2])
				if _, err := rm.ReloadActiveContext(context.Background(), "alpha"); err != nil {
					t.Errorf("ReloadActiveContext: %v", err)
				}
			}
		}()
	}
	for n := 0; n < 40; n++ {
		target := []string{"alpha", "beta"}[n%2]
		if err := rm.SwitchContext(context.Background(), target); err != nil {
			t.Errorf("SwitchContext: %v", err)
		}
		if got := rm.GetCurrentContext(); got != target {
			t.Errorf("a reload moved the active context to %q after a switch to %q", got, target)
		}
	}
	writers.Wait()
	close(stop)
	readers.Wait()

	// The last change wins once its reload has run.
	if err := rm.SwitchContext(context.Background(), "alpha"); err != nil {
		t.Fatal(err)
	}
	rm.mappings.Set("alpha", "Last")
	if _, err := rm.ReloadActiveContext(context.Background(), "alpha"); err != nil {
		t.Fatal(err)
	}
	if view := viewOf(t, rm.ClientManager); !strings.HasPrefix(view.bearerToken, "Last-") {
		t.Fatalf("token = %q, want one of the last mapping", view.bearerToken)
	}
}
