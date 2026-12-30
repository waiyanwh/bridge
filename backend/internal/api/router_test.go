package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/handlers"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// fakeCluster is an API server that answers inside the process. Nothing is
// sent over the network.
type fakeCluster struct {
	mu       sync.Mutex // some handlers send requests in parallel
	requests []string
	answer   func(r *http.Request) (status int, body string)
}

func (f *fakeCluster) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	f.requests = append(f.requests, r.Method+" "+r.URL.Path)
	f.mu.Unlock()
	status, body := http.StatusInternalServerError, `{}`
	if f.answer != nil {
		status, body = f.answer(r)
	}
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": {"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
		Request:    r,
	}, nil
}

// newRouter returns the complete API in front of cluster. The service is
// connected to the context "default".
func newRouter(t *testing.T, cluster *fakeCluster, mw ...gin.HandlerFunc) *gin.Engine {
	t.Helper()
	t.Setenv("HOME", t.TempDir()) // keep the AWS handlers away from real files

	config := &rest.Config{Host: "https://cluster.invalid", Transport: cluster}
	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	engine.Use(mw...)
	SetupRoutes(engine, Options{K8sService: k8s.NewServiceLegacy(clientset, config)})
	return engine
}

func send(engine *gin.Engine, method, target, body string, headers map[string]string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, target, bytes.NewBufferString(body))
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	recorder := httptest.NewRecorder()
	engine.ServeHTTP(recorder, request)
	return recorder
}

func errorOf(t *testing.T, recorder *httptest.ResponseRecorder) (code, message, currentContext string) {
	t.Helper()
	var body struct{ Error, Message, CurrentContext string }
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %q is not JSON: %v", recorder.Body, err)
	}
	return body.Error, body.Message, body.CurrentContext
}

// notAboutTheCluster lists the routes that do not use the active cluster.
func notAboutTheCluster(method, path string) bool {
	return !strings.HasPrefix(path, "/api/v1/") ||
		strings.HasPrefix(path, "/api/v1/system/") ||
		strings.HasPrefix(path, "/api/v1/contexts") ||
		strings.HasPrefix(path, "/api/v1/aws/") ||
		(strings.HasPrefix(path, "/api/v1/tunnels") && method != http.MethodPost)
}

// The context guard has accepted a request for alpha, and then the active
// context changed before the handler looked up its client. Every route must
// refuse with the guard's answer, and none may contact the cluster.
func TestEveryClusterRouteRefusesAContextThatChangedAfterTheGuard(t *testing.T) {
	bodies := map[string]string{
		"POST /api/v1/workloads/:kind/:namespace/:name/scale": `{"replicas":3}`,
		"POST /api/v1/cronjobs/:namespace/:name/suspend":      `{"suspend":true}`,
		"POST /api/v1/tunnels":                                `{"namespace":"shop","resourceType":"pod","resourceName":"web-1","targetPort":80}`,
		"PUT /api/v1/yaml/:resourceType/:namespace/:name":     `{"yaml":"kind: Pod\nmetadata:\n  resourceVersion: \"1\"\n"}`,
		"POST /api/v1/access/generate":                        `{"userLabel":"dev","namespace":"shop","permissions":{"resources":["pods"],"verbs":["get"]},"duration":"1h"}`,
		"POST /api/v1/bridge/access":                          `{"userLabel":"dev","namespace":"shop","permissions":{"resources":["pods"],"verbs":["get"]},"duration":"1h"}`,
	}
	fill := strings.NewReplacer(":kind", "deployment", ":resourceType", "deployments", ":group", "example.com",
		":version", "v1", ":resource", "widgets", ":namespace", "shop", ":name", "web")

	cluster := &fakeCluster{}
	engine := newRouter(t, cluster, middleware.ContextGuard(func() string { return "alpha" }))

	checked := 0
	for _, route := range engine.Routes() {
		key := route.Method + " " + route.Path
		if notAboutTheCluster(route.Method, route.Path) {
			continue
		}
		if strings.HasSuffix(route.Path, "/logs") || route.Path == "/api/v1/logs/stream" || route.Path == "/api/v1/exec" {
			continue // WebSockets close with a code instead; see the handlers' tests
		}
		checked++

		recorder := send(engine, route.Method, fill.Replace(route.Path), bodies[key], map[string]string{middleware.ContextHeader: "alpha"})
		if recorder.Code != http.StatusConflict {
			t.Errorf("%s: got %d %s, want 409", key, recorder.Code, recorder.Body)
			continue
		}
		code, message, current := errorOf(t, recorder)
		if want := middleware.ContextMismatchBody("default"); code != middleware.CodeContextMismatch || current != "default" || message != want["message"] {
			t.Errorf("%s: got %s, want the context guard's answer", key, recorder.Body)
		}
	}
	if checked < 35 {
		t.Errorf("only %d routes were checked", checked)
	}
	if len(cluster.requests) != 0 {
		t.Errorf("the wrong cluster was contacted: %v", cluster.requests)
	}

	// Without the change of context the same request goes through.
	cluster.answer = func(*http.Request) (int, string) {
		return http.StatusOK, `{"kind":"Deployment","apiVersion":"apps/v1"}`
	}
	engine = newRouter(t, cluster, middleware.ContextGuard(func() string { return "default" }))
	recorder := send(engine, http.MethodPost, "/api/v1/workloads/deployment/shop/web/scale", `{"replicas":3}`, map[string]string{middleware.ContextHeader: "default"})
	if recorder.Code != http.StatusOK || len(cluster.requests) != 1 {
		t.Errorf("got %d %s after %v", recorder.Code, recorder.Body, cluster.requests)
	}
}

// Before the fix GET /yaml/secrets/... returned every value without going
// through the reveal endpoint.
func TestSecretsAreNotServedByTheGenericEndpoints(t *testing.T) {
	cluster := &fakeCluster{answer: func(*http.Request) (int, string) {
		return http.StatusOK, `{"kind":"Secret","apiVersion":"v1","metadata":{"name":"db"},"data":{"password":"ZmFrZQ=="}}`
	}}
	engine := newRouter(t, cluster)

	const manifest = `{"yaml":"kind: Secret\nmetadata:\n  resourceVersion: \"1\"\n"}`
	for _, request := range []struct {
		method, target string
		wantStatus     int
		wantCode       string
	}{
		{http.MethodGet, "/api/v1/yaml/secrets/shop/db", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		{http.MethodGet, "/api/v1/yaml/secret/shop/db", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		{http.MethodGet, "/api/v1/yaml/Secrets/shop/db", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		{http.MethodPut, "/api/v1/yaml/secrets/shop/db", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		{http.MethodPut, "/api/v1/yaml/secret/shop/db", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		// An empty group is the core API group.
		{http.MethodGet, "/api/v1/custom//v1/secrets?namespace=shop", http.StatusForbidden, handlers.CodeSecretsNotEditable},
		// These would be joined to /api/v1/namespaces/shop/secrets/db.
		{http.MethodGet, "/api/v1/yaml/secrets/shop/db?group=..&version=api/v1", http.StatusBadRequest, "INVALID_RESOURCE_TYPE"},
		{http.MethodPut, "/api/v1/yaml/secrets/shop/db?group=..&version=api/v1", http.StatusBadRequest, "INVALID_RESOURCE_TYPE"},
	} {
		body := ""
		if request.method == http.MethodPut {
			body = manifest
		}
		recorder := send(engine, request.method, request.target, body, nil)
		if recorder.Code != request.wantStatus {
			t.Errorf("%s %s: got %d %s, want %d", request.method, request.target, recorder.Code, recorder.Body, request.wantStatus)
			continue
		}
		if code, message, _ := errorOf(t, recorder); code != request.wantCode || message == "" {
			t.Errorf("%s %s: got %s, want %s", request.method, request.target, recorder.Body, request.wantCode)
		}
	}
	if len(cluster.requests) != 0 {
		t.Errorf("the cluster was asked for secrets: %v", cluster.requests)
	}

	// The explicit reveal path still works.
	if recorder := send(engine, http.MethodGet, "/api/v1/secrets/shop/db/reveal", "", nil); recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), "fake") {
		t.Errorf("reveal: got %d %s", recorder.Code, recorder.Body)
	}
	// A custom resource that happens to be called "secrets" is not a Secret.
	if recorder := send(engine, http.MethodGet, "/api/v1/yaml/secrets/shop/db?group=example.com&version=v1", "", nil); recorder.Code != http.StatusOK {
		t.Errorf("custom resource: got %d %s", recorder.Code, recorder.Body)
	}
}

func TestSensitiveResponsesAreNotStored(t *testing.T) {
	engine := newRouter(t, &fakeCluster{answer: func(*http.Request) (int, string) {
		return http.StatusOK, `{"kind":"ConfigMap","apiVersion":"v1","metadata":{"name":"db","resourceVersion":"7"}}`
	}})

	registered := map[string]bool{}
	for _, route := range engine.Routes() {
		registered[route.Path] = true
	}
	for _, route := range NoStoreRoutes() {
		if !registered[route] {
			t.Errorf("%s is not a route", route)
		}
	}

	for _, target := range []string{
		"/api/v1/secrets/shop/db/reveal",
		"/api/v1/yaml/configmaps/shop/db",
		"/api/v1/bridge/access/shop/db/kubeconfig",
		"/api/v1/helm/releases/shop/db/values",
	} {
		recorder := send(engine, http.MethodGet, target, "", nil)
		if got := recorder.Header().Get("Cache-Control"); got != "no-store" || recorder.Header().Get("ETag") != "" {
			t.Errorf("%s: Cache-Control %q, ETag %q; want no-store and none", target, got, recorder.Header().Get("ETag"))
		}
	}
	if got := send(engine, http.MethodGet, "/api/v1/configmaps/shop/db", "", nil).Header().Get("ETag"); got == "" {
		t.Error("ordinary responses lost their ETag")
	}
}

func TestApplyYAMLReportsConcurrentChanges(t *testing.T) {
	const live = "42"
	cluster := &fakeCluster{}
	cluster.answer = func(r *http.Request) (int, string) {
		if r.Method == http.MethodGet {
			return http.StatusOK, `{"kind":"ConfigMap","apiVersion":"v1","metadata":{"name":"settings","namespace":"shop","resourceVersion":"` + live + `"}}`
		}
		sent, _ := io.ReadAll(r.Body)
		if !bytes.Contains(sent, []byte(`"resourceVersion":"`+live+`"`)) {
			return http.StatusConflict, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Conflict","code":409,"message":"the object has been modified"}`
		}
		return http.StatusOK, string(sent)
	}
	engine := newRouter(t, cluster)

	apply := func(metadata string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: settings\n" + metadata})
		return send(engine, http.MethodPut, "/api/v1/yaml/configmaps/shop/settings", string(body), nil)
	}

	opened := send(engine, http.MethodGet, "/api/v1/yaml/configmaps/shop/settings", "", nil)
	if !strings.Contains(opened.Body.String(), fmt.Sprintf(`resourceVersion: \"%s\"`, live)) {
		t.Fatalf("the YAML has no resourceVersion: %s", opened.Body)
	}

	stale := apply("  resourceVersion: \"41\"\n")
	code, message, _ := errorOf(t, stale)
	if stale.Code != http.StatusConflict || code != handlers.CodeConflict || !strings.Contains(message, "since you opened it") {
		t.Fatalf("stale edit: got %d %s, want 409 CONFLICT", stale.Code, stale.Body)
	}

	before := len(cluster.requests)
	missing := apply("")
	if code, _, _ := errorOf(t, missing); missing.Code != http.StatusBadRequest || code != handlers.CodeResourceVersionRequired {
		t.Fatalf("missing resourceVersion: got %d %s, want 400", missing.Code, missing.Body)
	}
	if len(cluster.requests) != before {
		t.Fatalf("an edit without resourceVersion reached the cluster: %v", cluster.requests[before:])
	}

	if fresh := apply("  resourceVersion: \"" + live + "\"\n"); fresh.Code != http.StatusOK {
		t.Fatalf("current edit: got %d %s", fresh.Code, fresh.Body)
	}
}
