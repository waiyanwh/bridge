package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/aws"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/protection"
)

// Fake clusters: nothing listens there, and no test sends a request to them.
const mappingKubeconfig = `apiVersion: v1
kind: Config
current-context: active
clusters:
- {name: active-cluster, cluster: {server: "https://127.0.0.1:1"}}
- {name: other-cluster, cluster: {server: "https://127.0.0.1:2"}}
contexts:
- {name: active, context: {cluster: active-cluster, user: exec-user}}
- {name: other, context: {cluster: other-cluster, user: exec-user}}
- {name: no-exec, context: {cluster: other-cluster, user: plain-user}}
users:
- name: exec-user
  user:
    exec: {apiVersion: client.authentication.k8s.io/v1beta1, command: bridge-test-plugin-that-does-not-exist, interactiveMode: Never}
- {name: plain-user, user: {}}
`

type mappingTest struct {
	handler *AWSSSOHandler
	manager *k8s.ClientManager
	engine  *gin.Engine
}

// newMappingTest uses the real client manager, with Bridge's storage and the
// kubeconfig in temporary directories. The session has no sign-in token, so
// generating an EKS token fails before AWS would be contacted.
func newMappingTest(t *testing.T) *mappingTest {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	kubeconfig := filepath.Join(t.TempDir(), "kubeconfig")
	if err := os.WriteFile(kubeconfig, []byte(mappingKubeconfig), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KUBECONFIG", kubeconfig)
	if err := aws.NewStorage().StoreSession(&aws.SSOSession{Name: "corp", StartUrl: "https://corp.example.com/start", Region: "us-east-1"}); err != nil {
		t.Fatal(err)
	}

	manager, err := k8s.NewClientManager()
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	service := k8s.NewService(manager)
	handler, contexts := NewAWSSSOHandler(service), NewContextHandler(service, protection.NewStoreAt(t.TempDir()))
	engine := gin.New()
	engine.POST("/map", handler.MapContext)
	engine.DELETE("/map/*contextName", handler.DeleteContextMapping)
	engine.POST("/reload", contexts.ReloadContext)
	return &mappingTest{handler: handler, manager: manager, engine: engine}
}

func (m *mappingTest) send(t *testing.T, ctx context.Context, method, path, body string) (int, map[string]any) {
	t.Helper()
	recorder := httptest.NewRecorder()
	m.engine.ServeHTTP(recorder, httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(ctx))
	var answer map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &answer); err != nil {
		t.Fatalf("body %q is not JSON: %v", recorder.Body, err)
	}
	return recorder.Code, answer
}

func mapBody(contextName string) string {
	return `{"contextName":"` + contextName + `","sessionName":"corp","accountId":"000000000000","roleName":"Admin"}`
}

func isMapped(t *testing.T, contextName string) bool {
	t.Helper()
	_, err := aws.NewStorage().GetContextMapping(contextName)
	if err != nil && !errors.Is(err, aws.ErrContextMappingNotFound) {
		t.Fatal(err)
	}
	return err == nil
}

func activeClient(t *testing.T, manager *k8s.ClientManager) k8s.ActiveClient {
	t.Helper()
	active, err := manager.ActiveClient(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return active
}

// The reload sees the change it is for, and runs to its end although the
// client has gone.
func TestMappingChangeReloadsAfterItWasStored(t *testing.T) {
	m := newMappingTest(t)
	var reloads []string
	m.handler.reloadContext = func(ctx context.Context, contextName string) (bool, error) {
		if ctx.Err() != nil {
			t.Error("the reload is cancelled with the request")
		}
		state := " unmapped"
		if isMapped(t, contextName) {
			state = " mapped"
		}
		reloads = append(reloads, contextName+state)
		return true, nil
	}
	gone, cancel := context.WithCancel(context.Background())
	cancel()

	for _, request := range [][3]string{{http.MethodPost, "/map", mapBody("active")}, {http.MethodDelete, "/map/active", ""}} {
		status, answer := m.send(t, gone, request[0], request[1], request[2])
		if status != http.StatusOK || answer["success"] != true || answer["connection"] != "reconnected" {
			t.Errorf("%s: got %d %v", request[0], status, answer)
		}
		if _, present := answer["reconnectError"]; present {
			t.Errorf("%s: reconnectError in a success: %v", request[0], answer)
		}
	}
	if got := strings.Join(reloads, ", "); got != "active mapped, active unmapped" {
		t.Errorf("reloads = %s", got)
	}
}

func TestMappingTheActiveContextReportsAFailedReconnect(t *testing.T) {
	m := newMappingTest(t)
	before := activeClient(t, m.manager)

	status, answer := m.send(t, context.Background(), http.MethodPost, "/map", mapBody("active"))
	reason, _ := answer["reconnectError"].(string)
	if status != http.StatusOK || answer["success"] != true || answer["connection"] != "failed" || !strings.Contains(reason, "no valid token") {
		t.Fatalf("map: got %d %v", status, answer)
	}
	if !isMapped(t, "active") {
		t.Fatal("the mapping was not kept")
	}
	if activeClient(t, m.manager).Clientset != before.Clientset {
		t.Fatal("a failed reconnect replaced the client")
	}

	// Trying again without a sign-in fails the same way, as an error.
	status, answer = m.send(t, context.Background(), http.MethodPost, "/reload", `{"contextName":"active"}`)
	if status != http.StatusBadRequest || answer["error"] != "RECONNECT_FAILED" || answer["message"] != reason {
		t.Fatalf("reload: got %d %v", status, answer)
	}

	// Without the mapping the kubeconfig's own credentials are used again.
	status, answer = m.send(t, context.Background(), http.MethodDelete, "/map/active", "")
	if status != http.StatusOK || answer["connection"] != "reconnected" {
		t.Fatalf("unmap: got %d %v", status, answer)
	}
	after := activeClient(t, m.manager)
	if after.Clientset == before.Clientset || after.Config.ExecProvider == nil {
		t.Fatal("the client was not rebuilt from the kubeconfig")
	}
}

func TestMappingAnotherContextLeavesTheConnection(t *testing.T) {
	m := newMappingTest(t)
	before := activeClient(t, m.manager)
	for _, request := range [][3]string{
		{http.MethodPost, "/map", mapBody("other")},
		{http.MethodDelete, "/map/other", ""},
		{http.MethodPost, "/reload", `{"contextName":"other"}`},
	} {
		status, answer := m.send(t, context.Background(), request[0], request[1], request[2])
		if status != http.StatusOK || answer["connection"] != "unchanged" || answer["reconnectError"] != nil {
			t.Errorf("%s %s: got %d %v", request[0], request[1], status, answer)
		}
	}
	if after := activeClient(t, m.manager); after.Clientset != before.Clientset || after.Context != "active" {
		t.Error("the active connection was touched")
	}
}

// The mapping is stored before the kubeconfig is edited and works without that
// edit, so it is applied in this case too.
func TestMappingIsAppliedWhenTheKubeconfigCannotBeEdited(t *testing.T) {
	m := newMappingTest(t)
	if err := m.manager.SwitchContext(context.Background(), "no-exec"); err != nil {
		t.Fatal(err)
	}
	m.handler.reloadContext = func(context.Context, string) (bool, error) { return true, nil }

	status, answer := m.send(t, context.Background(), http.MethodPost, "/map", mapBody("no-exec"))
	if status != http.StatusInternalServerError || answer["error"] != "KUBECONFIG_UPDATE_FAILED" || answer["message"] == "" || answer["connection"] != "reconnected" {
		t.Fatalf("got %d %v", status, answer)
	}
	if !isMapped(t, "no-exec") {
		t.Fatal("the mapping was not kept")
	}
}
