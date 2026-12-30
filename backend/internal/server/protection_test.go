package server

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// Nothing listens at this address, and no test sends a request to it.
const protectionKubeconfig = `apiVersion: v1
kind: Config
current-context: shop-prod
clusters:
- {name: fake, cluster: {server: "https://cluster.invalid"}}
users:
- {name: fake, user: {token: fake}}
contexts:
- {name: shop-prod, context: {cluster: fake, user: fake}}
- {name: shop-dev, context: {cluster: fake, user: fake}}
`

type protectionTest struct {
	t       *testing.T
	home    string
	handler http.Handler
}

func newProtectionTest(t *testing.T) *protectionTest {
	t.Helper()
	home := t.TempDir()
	kubeconfig := filepath.Join(home, "kubeconfig")
	if err := os.WriteFile(kubeconfig, []byte(protectionKubeconfig), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("KUBECONFIG", kubeconfig)
	test := &protectionTest{t: t, home: home}
	test.restart()
	return test
}

func (p *protectionTest) restart() {
	p.t.Helper()
	srv, err := New(Options{disableJanitor: true})
	if err != nil {
		p.t.Fatal(err)
	}
	p.handler = srv.Handler()
}

func (p *protectionTest) send(method, path, body string, headers ...string) (int, map[string]any) {
	p.t.Helper()
	request := httptest.NewRequest(method, "http://127.0.0.1:8080/api/v1"+path, strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		request.Header.Set(headers[i], headers[i+1])
	}
	recorder := httptest.NewRecorder()
	p.handler.ServeHTTP(recorder, request)
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		p.t.Fatalf("%s %s: %d %q is not JSON", method, path, recorder.Code, recorder.Body)
	}
	return recorder.Code, answer
}

// tryChange sends a change that the handler rejects as invalid when the guard
// lets it through, so that no cluster is contacted either way.
func (p *protectionTest) tryChange() (status int, code any) {
	p.t.Helper()
	status, answer := p.send(http.MethodPost, "/workloads/deployment/shop/web/scale", `{"replicas":"x"}`)
	return status, answer["error"]
}

func (p *protectionTest) wantLocked(want bool) {
	p.t.Helper()
	status, code := p.tryChange()
	if want && (status != http.StatusForbidden || code != "CONTEXT_PROTECTED") {
		p.t.Errorf("got %d %v, want 403 CONTEXT_PROTECTED", status, code)
	}
	if !want && status != http.StatusBadRequest {
		p.t.Errorf("got %d %v, want the change to reach its handler", status, code)
	}
}

func (p *protectionTest) context(name string) map[string]any {
	p.t.Helper()
	_, answer := p.send(http.MethodGet, "/contexts", "")
	for _, item := range answer["contexts"].([]any) {
		if entry := item.(map[string]any); entry["name"] == name {
			return entry
		}
	}
	p.t.Fatalf("%s is not listed: %v", name, answer)
	return nil
}

func TestProtectionOfTheActiveContext(t *testing.T) {
	p := newProtectionTest(t)

	if got, want := p.context("shop-prod"), (map[string]any{
		"name": "shop-prod", "cluster": "fake", "user": "fake", "namespace": "", "isCurrent": true,
		"protected": true, "protectedBy": "default",
	}); !reflect.DeepEqual(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if got := p.context("shop-dev"); got["protected"] != false || got["protectedBy"] != nil {
		t.Errorf("shop-dev: %v", got)
	} else if _, present := got["protectedBy"]; !present {
		t.Error("protectedBy is missing instead of null")
	}
	p.wantLocked(true)

	// Unlocking another context does not help. This one is not even protected.
	if status, answer := p.send(http.MethodPost, "/contexts/unlock", `{"contextName":"shop-dev"}`); status != http.StatusConflict || answer["error"] != "CONTEXT_NOT_PROTECTED" {
		t.Errorf("unlock shop-dev: %d %v", status, answer)
	}
	p.wantLocked(true)

	status, answer := p.send(http.MethodPost, "/contexts/unlock", `{"contextName":"shop-prod"}`)
	until, err := time.Parse(time.RFC3339, answer["unlockedUntil"].(string))
	if left := time.Until(until); status != http.StatusOK || err != nil || left < 14*time.Minute || left > 15*time.Minute {
		t.Errorf("unlock: %d %v, %v left", status, answer, left)
	}
	if answer["contextName"] != "shop-prod" || answer["protected"] != true || answer["protectedBy"] != "default" {
		t.Errorf("unlock: %v", answer)
	}
	if got := p.context("shop-prod")["unlockedUntil"]; got != answer["unlockedUntil"] {
		t.Errorf("listed as unlocked until %v, want %v", got, answer["unlockedUntil"])
	}
	p.wantLocked(false)

	status, answer = p.send(http.MethodPost, "/contexts/lock", `{"contextName":"shop-prod"}`)
	if _, present := answer["unlockedUntil"]; status != http.StatusOK || present {
		t.Errorf("lock: %d %v", status, answer)
	}
	p.wantLocked(true)

	p.send(http.MethodPost, "/contexts/unlock", `{"contextName":"shop-prod","minutes":60}`)
	p.wantLocked(false)
	p.restart()
	p.wantLocked(true)
}

func TestUnlockStaysWithItsContext(t *testing.T) {
	p := newProtectionTest(t)
	p.send(http.MethodPut, "/contexts/protection", `{"contextName":"shop-dev","protected":true}`)
	p.send(http.MethodPost, "/contexts/unlock", `{"contextName":"shop-prod"}`)
	p.wantLocked(false)
	if status, answer := p.send(http.MethodPost, "/contexts/switch", `{"contextName":"shop-dev"}`); status != http.StatusOK {
		t.Fatalf("switch: %d %v", status, answer)
	}
	p.wantLocked(true)
	p.send(http.MethodPost, "/contexts/switch", `{"contextName":"shop-prod"}`)
	p.wantLocked(false)
}

func TestSetContextProtection(t *testing.T) {
	p := newProtectionTest(t)

	status, answer := p.send(http.MethodPut, "/contexts/protection", `{"contextName":"shop-prod","protected":false}`)
	if want := map[string]any{"contextName": "shop-prod", "protected": false, "protectedBy": nil}; status != http.StatusOK || !reflect.DeepEqual(answer, want) {
		t.Errorf("got %d %v, want %v", status, answer, want)
	}
	p.wantLocked(false)
	p.restart()
	p.wantLocked(false)

	if _, answer := p.send(http.MethodPut, "/contexts/protection", `{"contextName":"shop-prod","protected":true}`); answer["protectedBy"] != "user" {
		t.Errorf("got %v, want protected by the user", answer)
	}
	p.wantLocked(true)
	if _, answer := p.send(http.MethodPut, "/contexts/protection", `{"contextName":"shop-prod","protected":null}`); answer["protectedBy"] != "default" {
		t.Errorf("got %v, want protected by the default rule", answer)
	}

	file := filepath.Join(p.home, ".bridge", "context-protection.json")
	if err := os.WriteFile(file, []byte(`{"overrides":`), fs.FileMode(0o600)); err != nil {
		t.Fatal(err)
	}
	_, answer = p.send(http.MethodGet, "/contexts", "")
	if message, _ := answer["protectionError"].(string); !strings.Contains(message, "Every context is treated as protected") {
		t.Errorf("the damaged file is not reported: %v", answer)
	}
	if p.context("shop-dev")["protected"] != true {
		t.Error("a damaged file left a context unprotected")
	}
	if status, answer := p.send(http.MethodPut, "/contexts/protection", `{"contextName":"shop-prod","protected":false}`); status != http.StatusInternalServerError || answer["error"] != "PROTECTION_NOT_SAVED" {
		t.Errorf("got %d %v, want PROTECTION_NOT_SAVED", status, answer)
	}
	p.wantLocked(true)
}

func TestProtectionRequestsThatAreRefused(t *testing.T) {
	p := newProtectionTest(t)
	for _, tt := range []struct {
		method, path, body string
		status             int
		code               string
	}{
		{"POST", "/contexts/unlock", ``, 400, "INVALID_REQUEST"},
		{"POST", "/contexts/unlock", `{"minutes":15}`, 400, "INVALID_REQUEST"},
		{"POST", "/contexts/unlock", `{"contextName":"shop-prod","minutes":0}`, 400, "INVALID_DURATION"},
		{"POST", "/contexts/unlock", `{"contextName":"shop-prod","minutes":61}`, 400, "INVALID_DURATION"},
		{"POST", "/contexts/unlock", `{"contextName":"shop-prod","minutes":-5}`, 400, "INVALID_DURATION"},
		// As nanoseconds this wraps around to a few minutes.
		{"POST", "/contexts/unlock", `{"contextName":"shop-prod","minutes":307445734561826}`, 400, "INVALID_DURATION"},
		{"POST", "/contexts/unlock", `{"contextName":"shop-prod","minutes":1.5}`, 400, "INVALID_REQUEST"},
		{"POST", "/contexts/unlock", `{"contextName":"other-prod"}`, 404, "CONTEXT_NOT_FOUND"},
		{"POST", "/contexts/lock", `{}`, 400, "INVALID_REQUEST"},
		{"PUT", "/contexts/protection", `{"contextName":"shop-prod"}`, 400, "INVALID_REQUEST"},
		{"PUT", "/contexts/protection", `{"contextName":"shop-prod","protected":"false"}`, 400, "INVALID_REQUEST"},
		{"PUT", "/contexts/protection", `{"protected":false}`, 400, "INVALID_REQUEST"},
		{"PUT", "/contexts/protection", `{"contextName":"other-prod","protected":false}`, 404, "CONTEXT_NOT_FOUND"},
	} {
		status, answer := p.send(tt.method, tt.path, tt.body)
		if message, _ := answer["message"].(string); status != tt.status || answer["error"] != tt.code || message == "" {
			t.Errorf("%s %s %s: got %d %v, want %d %s", tt.method, tt.path, tt.body, status, answer, tt.status, tt.code)
		}
	}
	p.wantLocked(true)

	// The unlock goes through the same checks as every other route.
	if status, answer := p.send("POST", "/contexts/unlock", `{"contextName":"shop-prod"}`, "Origin", "https://evil.example"); status != http.StatusForbidden || answer["error"] != "FORBIDDEN_ORIGIN" {
		t.Errorf("another origin: %d %v", status, answer)
	}
	p.wantLocked(true)
}
