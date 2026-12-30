package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/waiyan/bridge/internal/k8s"
)

const secretValue = "aHVudGVyMi12YWx1ZQ=="

// fakeCluster is an API server with the objects by path. It records every
// request it gets.
type fakeCluster struct {
	*httptest.Server
	objects map[string]string
	mu      sync.Mutex
	got     []string
}

func newFakeCluster(t *testing.T, objects map[string]string) *fakeCluster {
	t.Helper()
	f := &fakeCluster{objects: objects}
	f.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.got = append(f.got, r.Method+" "+r.URL.RequestURI())
		f.mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer fake-kubeconfig-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		object, ok := f.objects[r.URL.Path]
		if strings.Contains(r.URL.Query().Get("labelSelector"), "owner=helm") {
			object = `{"kind":"SecretList","apiVersion":"v1","items":[]}` // there are no releases
		}
		if strings.HasSuffix(r.URL.Path, "/log") {
			w.Header().Set("Content-Type", "text/plain")
		} else {
			w.Header().Set("Content-Type", "application/json")
		}
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			object = `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404,"message":"it is not there"}`
		}
		_, _ = w.Write([]byte(object))
	}))
	t.Cleanup(f.Close)
	return f
}

func (f *fakeCluster) requests() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.got)
}

// useCluster makes f the only context, "staging", of a home directory of its own.
func useCluster(t *testing.T, server string) (home, kubeconfig string) {
	t.Helper()
	home = t.TempDir()
	kubeconfig = filepath.Join(home, "kubeconfig")
	content := `{"apiVersion":"v1","kind":"Config","current-context":"staging",
		"clusters":[{"name":"c","cluster":{"server":"` + server + `","insecure-skip-tls-verify":true}}],
		"contexts":[{"name":"staging","context":{"cluster":"c","user":"u"}}],
		"users":[{"name":"u","user":{"token":"fake-kubeconfig-token"}}]}`
	if err := os.WriteFile(kubeconfig, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("KUBECONFIG", kubeconfig)
	t.Setenv(contextsVariable, "")
	return home, kubeconfig
}

const podJSON = `{"kind":"Pod","apiVersion":"v1","metadata":{"name":"web-1","namespace":"shop","labels":{"app":"web"},"managedFields":[{"manager":"noise"}]},
	"spec":{"containers":[{"name":"main","image":"web:1","env":[{"name":"PASSWORD","valueFrom":{"secretKeyRef":{"name":"db","key":"password"}}}]}]},"status":{"phase":"Running"}}`

func clusterObjects() map[string]string {
	list := func(kind, items string) string {
		return `{"kind":"` + kind + `","apiVersion":"v1","items":[` + items + `]}`
	}
	const secret = `{"metadata":{"name":"db","namespace":"shop","annotations":{"kubectl.kubernetes.io/last-applied-configuration":"` + secretValue + `"}},"type":"Opaque","data":{"password":"` + secretValue + `"}}`
	return map[string]string{
		"/api/v1/pods":                                  list("PodList", podJSON),
		"/api/v1/namespaces/shop/pods":                  list("PodList", podJSON),
		"/api/v1/namespaces/shop/pods/web-1":            podJSON,
		"/api/v1/namespaces/shop/pods/web-1/log":        "first line\nlast line\n",
		"/api/v1/secrets":                               list("SecretList", secret),
		"/api/v1/namespaces/shop/secrets":               list("SecretList", secret),
		"/api/v1/namespaces/shop/secrets/db":            secret,
		"/api/v1/namespaces":                            list("NamespaceList", `{"metadata":{"name":"shop"}}`),
		"/api/v1/nodes":                                 list("NodeList", `{"metadata":{"name":"a"}}`),
		"/api/v1/nodes/a":                               `{"kind":"Node","apiVersion":"v1","metadata":{"name":"a"}}`,
		"/api/v1/events":                                list("EventList", ``),
		"/api/v1/services":                              list("ServiceList", ``),
		"/api/v1/configmaps":                            list("ConfigMapList", ``),
		"/api/v1/namespaces/shop/configmaps/c":          `{"kind":"ConfigMap","apiVersion":"v1","metadata":{"name":"c","namespace":"shop"},"data":{"k":"v"}}`,
		"/api/v1/serviceaccounts":                       list("ServiceAccountList", ``),
		"/api/v1/persistentvolumeclaims":                list("PersistentVolumeClaimList", ``),
		"/api/v1/persistentvolumes":                     list("PersistentVolumeList", ``),
		"/apis/storage.k8s.io/v1/storageclasses":        `{"kind":"StorageClassList","apiVersion":"storage.k8s.io/v1","items":[]}`,
		"/apis/discovery.k8s.io/v1/endpointslices":      `{"kind":"EndpointSliceList","apiVersion":"discovery.k8s.io/v1","items":[]}`,
		"/apis/networking.k8s.io/v1/ingresses":          `{"kind":"IngressList","apiVersion":"networking.k8s.io/v1","items":[]}`,
		"/apis/networking.k8s.io/v1/networkpolicies":    `{"kind":"NetworkPolicyList","apiVersion":"networking.k8s.io/v1","items":[]}`,
		"/apis/autoscaling/v2/horizontalpodautoscalers": `{"kind":"HorizontalPodAutoscalerList","apiVersion":"autoscaling/v2","items":[]}`,
		"/apis/apps/v1/deployments":                     `{"kind":"DeploymentList","apiVersion":"apps/v1","items":[]}`,
		"/apis/apps/v1/statefulsets":                    `{"kind":"StatefulSetList","apiVersion":"apps/v1","items":[]}`,
		"/apis/apps/v1/daemonsets":                      `{"kind":"DaemonSetList","apiVersion":"apps/v1","items":[]}`,
		"/apis/batch/v1/jobs":                           `{"kind":"JobList","apiVersion":"batch/v1","items":[]}`,
		"/apis/batch/v1/cronjobs":                       `{"kind":"CronJobList","apiVersion":"batch/v1","items":[]}`,
		"/apis/apps/v1/namespaces/shop/deployments/web": `{"kind":"Deployment","apiVersion":"apps/v1","metadata":{"name":"web","namespace":"shop"},"spec":{"selector":{"matchLabels":{"app":"web"}}}}`,
		"/apis/metrics.k8s.io/v1beta1/nodes":            `{"items":[]}`,
	}
}

// Every tool, with the real client, through the command as an agent starts it.
func TestCommandAgainstACluster(t *testing.T) {
	cluster := newFakeCluster(t, clusterObjects())
	home, kubeconfig := useCluster(t, cluster.URL)
	kubeconfigBefore, _ := os.ReadFile(kubeconfig)

	object := map[string]string{"list_contexts": `{}`,
		"get_pod": `"namespace":"shop","name":"web-1"`, "get_pod_logs": `"namespace":"shop","name":"web-1"`, "get_node": `"name":"a"`,
		"get_workload": `"kind":"deployment","namespace":"shop","name":"web"`, "get_config_map": `"namespace":"shop","name":"c"`,
		"get_resource_yaml": `"kind":"Pod","namespace":"shop","name":"web-1"`, "get_helm_release_history": `"namespace":"shop","name":"none"`,
	}
	var input strings.Builder
	input.WriteString(`{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}` + "\n")
	tools := append([]tool{{name: "list_contexts"}}, clusterTools()...)
	for _, tool := range tools {
		arguments := `{"context":"staging"}`
		if extra, ok := object[tool.name]; ok && extra != `{}` {
			arguments = `{"context":"staging",` + extra + `}`
		} else if ok {
			arguments = extra
		}
		input.WriteString(`{"jsonrpc":"2.0","id":"` + tool.name + `","method":"tools/call","params":{"name":"` + tool.name + `","arguments":` + arguments + `}}` + "\n")
	}

	// The input stays open until everything is answered, like that of an agent:
	// client-go spreads this many requests over more time than the server goes on
	// after the end of its input.
	var stdout, stderr lockedBuffer
	stdin, agent := io.Pipe()
	exited := make(chan int, 1)
	go func() { exited <- (Command{Program: "bridge", Version: "1"}).Run(nil, stdin, &stdout, &stderr) }()
	if _, err := io.WriteString(agent, input.String()); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(20 * time.Second); strings.Count(stdout.String(), "\n") <= len(tools) && time.Now().Before(deadline); {
		time.Sleep(5 * time.Millisecond)
	}
	agent.Close()
	if code := <-exited; code != 0 {
		t.Fatalf("code = %d, stderr = %s", code, &stderr)
	}
	results := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(stdout.String()), "\n") {
		var a answer
		if err := json.Unmarshal([]byte(line), &a); err != nil {
			t.Fatalf("stdout has %q", line)
		}
		var id string
		if json.Unmarshal(a.ID, &id) != nil {
			continue // initialize
		}
		text, isError := a.tool(t)
		if isError != (id == "get_helm_release_history") {
			t.Errorf("%s: %s", id, text)
		}
		results[id] = text
	}
	if len(results) != len(tools) {
		t.Errorf("%d results for %d tools", len(results), len(tools))
	}

	for id, want := range map[string]string{
		"list_pods":                `"name":"web-1"`,
		"get_pod":                  `"image":"web:1"`,
		"get_pod_logs":             `"log":"first line\nlast line\n"`,
		"list_secrets":             `"keys":["password"],"age":`,
		"get_workload":             `"pods":[{"name":"web-1"`,
		"get_resource_yaml":        `secretKeyRef:\n          key: password\n          name: db`,
		"get_helm_release_history": `Not found: helm releases "none" not found`,
	} {
		if !strings.Contains(results[id], want) {
			t.Errorf("%s = %s, want %s", id, results[id], want)
		}
	}
	if strings.Contains(results["get_resource_yaml"], "managedFields") {
		t.Error("the YAML has managedFields")
	}
	everything := stdout.String() + stderr.String()
	audit, err := os.ReadFile(filepath.Join(home, ".bridge", auditFileName))
	if err != nil || strings.Count(string(audit), "\n") != len(tools) {
		t.Errorf("audit = %s, %v", audit, err)
	}
	for _, secret := range []string{secretValue, "hunter2", "fake-kubeconfig-token"} {
		if strings.Contains(everything+string(audit), secret) {
			t.Errorf("%q is in the output", secret)
		}
	}

	requests := cluster.requests()
	for _, request := range requests {
		if !strings.HasPrefix(request, "GET ") || strings.Contains(request, "follow=true") || strings.Contains(request, "watch=") || strings.Contains(request, "/secrets/") {
			t.Errorf("sent %s", request)
		}
	}
	if !slices.Contains(requests, "GET /api/v1/namespaces/shop/pods/web-1/log?container=main&tailLines=200") {
		t.Errorf("requests = %q", requests)
	}
	if after, _ := os.ReadFile(kubeconfig); !bytes.Equal(after, kubeconfigBefore) {
		t.Error("the kubeconfig was changed")
	}
}

// Even with the client in hand, nothing but reads leaves the process.
func TestConnectionsRefuseToWrite(t *testing.T) {
	cluster := newFakeCluster(t, clusterObjects())
	useCluster(t, cluster.URL)
	clusters, err := NewKubeconfigClusters()
	if err != nil {
		t.Fatal(err)
	}
	reader, err := clusters.Reader("staging")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := reader.Namespaces(context.Background()); err != nil {
		t.Fatal(err)
	}
	before := len(cluster.requests())
	service := reader.(serviceReader).service
	if _, err := service.GetSecret(context.Background(), "shop", "db"); outcomeOf(err) != outcomeRefusedNotReading {
		t.Errorf("reading a secret: %v", err)
	}
	client, err := service.DynamicClient(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ref, _, _ := k8s.ReadableResource("pod", "shop", "web-1")
	manifest := `{"apiVersion":"v1","kind":"Pod","metadata":{"name":"web-1","namespace":"shop","resourceVersion":"1"}}`
	if _, err := k8s.ApplyResourceYAML(context.Background(), client, ref, manifest); outcomeOf(err) != outcomeRefusedNotReading {
		t.Errorf("applying YAML: %v", err)
	}
	// Applying reads the object first.
	if sent := cluster.requests()[before:]; !slices.Equal(sent, []string{"GET /api/v1/namespaces/shop/pods/web-1"}) {
		t.Errorf("sent %q", sent)
	}
}

func outcomeOf(err error) string {
	if err == nil {
		return outcomeOK
	}
	outcome, _ := describeError(err)
	return outcome
}

func TestCommandWithoutAKubeconfig(t *testing.T) {
	home, _ := useCluster(t, "https://127.0.0.1:1")
	t.Setenv("KUBECONFIG", filepath.Join(home, "missing"))
	input := `{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_contexts"}}`
	var stdout, stderr lockedBuffer
	code := (Command{Program: "bridge"}).Run(nil, strings.NewReader(input), &stdout, &stderr)
	if code != 0 || !strings.Contains(stdout.String(), "KUBECONFIG is set for this MCP server") {
		t.Errorf("code = %d, stdout = %s", code, &stdout)
	}
}

func TestCommandLine(t *testing.T) {
	for _, test := range []struct {
		args     []string
		env      string
		contexts []string
		wantErr  string
	}{
		{},
		{env: "a, b ,", contexts: []string{"a", "b"}},
		{args: []string{"--contexts", "c"}, env: "a", contexts: []string{"c"}},
		{args: []string{"-contexts=c,d"}, contexts: []string{"c", "d"}},
		{args: []string{"--contexts", ""}, wantErr: "empty"},
		{args: []string{"--contexts", ""}, env: "a", wantErr: "empty"},
		{env: " , ", wantErr: "empty"},
		{args: []string{"--port", "1"}, wantErr: "not defined"},
		{args: []string{"serve"}, wantErr: "unexpected argument"},
	} {
		t.Setenv(contextsVariable, test.env)
		var stderr bytes.Buffer
		contexts, err := Command{Program: "bridge"}.parse(test.args, &stderr)
		if !reflect.DeepEqual(contexts, test.contexts) || (err != nil) != (test.wantErr != "") || err != nil && !strings.Contains(err.Error(), test.wantErr) {
			t.Errorf("%q, env %q: %q, %v", test.args, test.env, contexts, err)
		}
	}
	for _, test := range []struct {
		args []string
		code int
		want string
	}{{[]string{"--help"}, 0, "Usage: bridge mcp"}, {[]string{"-h"}, 0, "-contexts"}, {[]string{"--port", "1"}, 2, "not defined"}} {
		t.Setenv(contextsVariable, "")
		var stdout, stderr bytes.Buffer
		if code := (Command{Program: "bridge"}).Run(test.args, strings.NewReader(""), &stdout, &stderr); code != test.code || stdout.Len() != 0 || !strings.Contains(stderr.String(), test.want) {
			t.Errorf("%q: code = %d, stdout = %q, stderr = %q", test.args, code, &stdout, &stderr)
		}
	}
}
