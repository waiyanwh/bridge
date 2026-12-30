package mcp

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode"

	"github.com/waiyan/bridge/internal/api/handlers"
	"github.com/waiyan/bridge/internal/k8s"
)

func TestEveryToolIsReadOnly(t *testing.T) {
	server, _ := newTestServer(t, nil, nil)
	if err := checkTools(server.tools); err != nil {
		t.Error(err)
	}
	for _, unsafe := range []tool{
		{name: "list_things"}, // no annotations
		{name: "list_things", annotations: toolAnnotations{ReadOnlyHint: true, DestructiveHint: true, IdempotentHint: true}},
		{name: "delete_pod", annotations: readOnly},
		{name: "pod_exec", annotations: readOnly},
		{name: "list_contexts", annotations: readOnly}, // twice
	} {
		if checkTools(append(slices.Clone(server.tools), unsafe)) == nil {
			t.Errorf("%+v was accepted", unsafe.name)
		}
	}
}

// words splits a Go name: "GetPodLogs" is get, pod, logs.
func words(name string) (list []string) {
	for _, r := range name {
		if unicode.IsUpper(r) || len(list) == 0 {
			list = append(list, "")
		}
		list[len(list)-1] += string(unicode.ToLower(r))
	}
	return list
}

func TestReaderOnlyReads(t *testing.T) {
	reader := reflect.TypeFor[Reader]()
	for i := range reader.NumMethod() {
		method := reader.Method(i)
		for _, word := range words(method.Name) {
			if slices.Contains(changingVerbs, word) {
				t.Errorf("Reader.%s has the verb %q in its name", method.Name, word)
			}
		}
		for j := range method.Type.NumOut() {
			// A client, or an object as the cluster has it, could be used for more.
			if out := method.Type.Out(j).String(); strings.Contains(out, "kubernetes.") || strings.Contains(out, "v1.") || strings.Contains(out, "rest.") || strings.Contains(out, "dynamic.") {
				t.Errorf("Reader.%s returns a %s", method.Name, out)
			}
		}
	}
}

// The adapter has a client that could do more. This keeps it, and everything
// else in the package, from calling anything that changes a cluster.
func TestPackageCallsNothingThatChangesACluster(t *testing.T) {
	forbidden := []string{
		"Create", "Update", "UpdateStatus", "Patch", "Delete", "DeleteCollection", "Apply", "ApplyStatus", "ApplyScale", "UpdateScale",
		"Evict", "EvictV1", "Bind", "Post", "Put", "CreateToken", "ProxyGet", "Watch", "GetSecret", "Secrets",
		"ApplyResourceYAML", "CreateAccessGrant", "RevokeAccessGrant", "RequestAccessToken", "StoredAccessToken", "AlignAccessExpiry", "NewPodExecutor",
		"SwitchContext", "ReloadActiveContext", "NewClientManager", "GetManager", "GetConfig", "ActiveClient", "Listen", "ListenAndServe",
	}
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
			continue
		}
		checked++
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, entry.Name(), nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		for _, spec := range file.Imports {
			for _, unwanted := range []string{"internal/api", "internal/server", "internal/tunnel", "internal/janitor", "remotecommand", "portforward", "client-go"} {
				if strings.Contains(spec.Path.Value, unwanted) {
					t.Errorf("%s imports %s", entry.Name(), spec.Path.Value)
				}
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			if selector, ok := node.(*ast.SelectorExpr); ok && slices.Contains(forbidden, selector.Sel.Name) {
				t.Errorf("%s uses %s", fset.Position(node.Pos()), selector.Sel.Name)
			}
			return true
		})
	}
	if checked < 8 {
		t.Errorf("only %d files were checked", checked)
	}
}

func jsonFields(t reflect.Type) (names []string) {
	for i := range t.NumField() {
		field := t.Field(i)
		if field.Anonymous {
			names = append(names, jsonFields(field.Type)...)
			continue
		}
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		names = append(names, name)
	}
	return names
}

// The read functions in internal/k8s have types of their own for what the HTTP
// handlers describe too. A field must have the same name in both. less lists the
// fields that are left out here on purpose.
func TestResultsNameFieldsLikeTheHTTPAPI(t *testing.T) {
	for _, pair := range []struct {
		here, http any
		less       []string
	}{
		{k8s.DeploymentInfo{}, handlers.DeploymentInfo{}, nil},
		{k8s.StatefulSetInfo{}, handlers.StatefulSetInfo{}, nil},
		{k8s.DaemonSetInfo{}, handlers.DaemonSetInfo{}, nil},
		{k8s.EventInfo{}, handlers.EventInfo{}, nil},
		{k8s.PVCInfo{}, handlers.PVCInfo{}, nil},
		{k8s.PVInfo{}, handlers.PVInfo{}, nil},
		{k8s.StorageClassInfo{}, handlers.StorageClassInfo{}, nil},
		{k8s.ClusterHealth{}, handlers.ClusterHealthStatus{}, nil},
		{k8s.ClusterUsage{}, handlers.ResourceUsage{}, nil},
		{k8s.ClusterOverview{}, handlers.DashboardStatsResponse{}, []string{"accessStats"}},
		{k8s.HelmReleaseInfo{}, handlers.HelmReleaseInfo{}, []string{"notes"}},
		{k8s.HelmRevisionInfo{}, handlers.HelmRevisionInfo{}, []string{"description"}},
	} {
		here, http := append(jsonFields(reflect.TypeOf(pair.here)), pair.less...), jsonFields(reflect.TypeOf(pair.http))
		slices.Sort(here)
		slices.Sort(http)
		if !slices.Equal(here, http) {
			t.Errorf("%T has %v, %T has %v", pair.here, here, pair.http, http)
		}
	}
}
