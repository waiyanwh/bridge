package api

import (
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/waiyan/bridge/internal/api/middleware"
)

// clusterChanges is every route that changes the cluster, with a body its
// handler accepts. A new route that is not GET fails
// TestEveryRouteIsClassified until it is added here, or to changesNothing with
// the reason why it changes nothing.
var clusterChanges = map[string]string{
	"POST /api/v1/workloads/:kind/:namespace/:name/restart": ``,
	"POST /api/v1/workloads/:kind/:namespace/:name/scale":   `{"replicas":3}`,
	"POST /api/v1/cronjobs/:namespace/:name/suspend":        `{"suspend":true}`,
	"PUT /api/v1/yaml/:resourceType/:namespace/:name":       `{"yaml":"kind: Deployment\nmetadata:\n  resourceVersion: \"1\"\n"}`,
	"POST /api/v1/access/generate":                          `{"userLabel":"dev","namespace":"shop","permissions":{"resources":["pods"],"verbs":["get"]},"duration":"1h"}`,
	"POST /api/v1/bridge/access":                            `{"userLabel":"dev","namespace":"shop","permissions":{"resources":["pods"],"verbs":["get"]},"duration":"1h"}`,
	"DELETE /api/v1/bridge/access/:namespace/:name":         ``,
	"GET /api/v1/exec":                                      ``,
}

func isAPIRoute(pattern string) bool { return strings.HasPrefix(pattern, "/api/") }

func TestEveryRouteIsClassified(t *testing.T) {
	registered := map[string]bool{}
	for _, route := range newRouter(t, &fakeCluster{}).Routes() {
		key := route.Method + " " + route.Path
		registered[key] = true
		if !isAPIRoute(route.Path) {
			continue
		}
		_, change := clusterChanges[key]
		_, harmless := changesNothing[key]
		if route.Method != http.MethodGet && change == harmless {
			t.Errorf("%s is not classified: add it to clusterChanges in this test, or to changesNothing if it cannot change the cluster", key)
		}
		if got := ChangesCluster(route.Method, route.Path); got != change {
			t.Errorf("ChangesCluster(%s) = %t, want %t", key, got, change)
		}
	}
	for _, table := range []map[string]string{clusterChanges, changesNothing, changingReads} {
		for key := range table {
			if !registered[key] {
				t.Errorf("%s is listed but is not a route", key)
			}
		}
	}

	if !ChangesCluster(http.MethodDelete, "/api/v1/something/new") {
		t.Error("an unknown route that is not GET does not count as a change")
	}
}

var fillRoute = strings.NewReplacer(":kind", "deployment", ":resourceType", "deployments", ":group", "example.com",
	":version", "v1", ":resource", "widgets", ":namespace", "shop", ":name", "web", ":id", "1a2b3c4d", "*contextName", "shop-prod")

// Runs every route of the real router against a locked and an unlocked
// context. "locked" must stop the changes and nothing else.
func TestProtectionGuardOnEveryRoute(t *testing.T) {
	t.Setenv("KUBECONFIG", filepath.Join(t.TempDir(), "none")) // the legacy AWS routes read it
	const active = "default"
	locked := true
	cluster := &fakeCluster{}
	newProtected := func() func(method, target, body string, headers map[string]string) (status int, code string) {
		current := func() string { return active }
		engine := newRouter(t, cluster,
			middleware.ContextGuard(current),
			middleware.ProtectionGuard(current, func(name string) bool { return name == active && locked }, ChangesCluster))
		return func(method, target, body string, headers map[string]string) (int, string) {
			recorder := send(engine, method, target, body, headers)
			if recorder.Code != http.StatusForbidden {
				return recorder.Code, ""
			}
			code, _, _ := errorOf(t, recorder)
			return recorder.Code, code
		}
	}
	request := newProtected()
	stated := map[string]string{middleware.ContextHeader: active}

	for key, body := range clusterChanges {
		method, pattern, _ := strings.Cut(key, " ")
		target := fillRoute.Replace(pattern)
		for name, headers := range map[string]map[string]string{"with the context stated": stated, "without it": nil} {
			locked = true
			cluster.requests = nil
			if status, code := request(method, target, body, headers); status != http.StatusForbidden || code != middleware.CodeContextProtected {
				t.Errorf("%s %s, locked: got %d %s, want 403 CONTEXT_PROTECTED", key, name, status, code)
			}
			if len(cluster.requests) != 0 {
				t.Errorf("%s %s, locked: the cluster was contacted: %v", key, name, cluster.requests)
			}

			locked = false
			if _, code := request(method, target, body, headers); code == middleware.CodeContextProtected {
				t.Errorf("%s %s: refused although unlocked", key, name)
			}
			if pattern != "/api/v1/exec" && len(cluster.requests) == 0 {
				t.Errorf("%s %s, unlocked: the request did not reach the cluster", key, name)
			}
		}
	}

	// The WebSocket handshake a browser sends is refused, too.
	locked = true
	handshake := map[string]string{"Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "AAAAAAAAAAAAAAAAAAAAAA=="}
	if _, code := request(http.MethodGet, "/api/v1/exec?namespace=shop&pod=web-1&context="+active, "", handshake); code != middleware.CodeContextProtected {
		t.Errorf("exec handshake: got %q, want CONTEXT_PROTECTED", code)
	}

	// Reads, the reveal and kubeconfig downloads, port forwards, and everything
	// that is not about the cluster. The empty bodies keep the last group from
	// doing anything.
	checked := 0
	for _, route := range newRouter(t, cluster).Routes() {
		key := route.Method + " " + route.Path
		if _, change := clusterChanges[key]; change || !isAPIRoute(route.Path) {
			continue
		}
		checked++
		if _, code := request(route.Method, fillRoute.Replace(route.Path), "", stated); code == middleware.CodeContextProtected {
			t.Errorf("%s was refused, but it changes nothing in the cluster", key)
		}
	}
	if checked < 50 {
		t.Errorf("only %d routes were checked", checked)
	}

	if status, _ := request(http.MethodDelete, "/api/v1/not/a/route", "", nil); status != http.StatusNotFound {
		t.Errorf("unknown path: got %d, want 404", status)
	}
}

// A change without a stated context is checked against the active one. If that
// changes before the handler looks up its client, the change must not land in
// the new, unchecked context.
func TestProtectionGuardPinsTheContextItChecked(t *testing.T) {
	cluster := &fakeCluster{}
	// The service is connected to "default"; the guard still saw "staging".
	engine := newRouter(t, cluster, middleware.ProtectionGuard(
		func() string { return "staging" },
		func(name string) bool { return name == "default" },
		ChangesCluster))
	recorder := send(engine, http.MethodPost, "/api/v1/workloads/deployment/shop/web/restart", "", nil)
	if code, _, _ := errorOf(t, recorder); recorder.Code != http.StatusConflict || code != middleware.CodeContextMismatch {
		t.Errorf("got %d %s, want 409 CONTEXT_MISMATCH", recorder.Code, recorder.Body)
	}
	if len(cluster.requests) != 0 {
		t.Errorf("the unchecked context was changed: %v", cluster.requests)
	}
}
