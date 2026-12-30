package handlers

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// fakeAPI answers a client's requests by path, without a network. A path it
// does not know is forbidden.
type fakeAPI map[string]string

func (api fakeAPI) RoundTrip(request *http.Request) (*http.Response, error) {
	status, body := http.StatusOK, api[request.URL.Path]
	if body == "" {
		status = http.StatusForbidden
		body = `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"fake: not allowed"}`
	}
	return &http.Response{
		StatusCode: status, Request: request,
		Header: http.Header{"Content-Type": {"application/json"}},
		Body:   io.NopCloser(bytes.NewBufferString(body)),
	}, nil
}

// get runs one handler against the fake API and returns its decoded answer.
func (api fakeAPI) get(t *testing.T, handler func(*k8s.Service) gin.HandlerFunc) (int, map[string]any) {
	t.Helper()
	config := &rest.Config{Host: "https://cluster.invalid", Transport: api}
	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/?namespace=shop", nil)
	handler(k8s.NewServiceLegacy(clientset, config))(c)

	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("got %d %s", recorder.Code, recorder.Body)
	}
	return recorder.Code, body
}

const (
	twoNodes = `{"kind":"NodeList","apiVersion":"v1","items":[
		{"metadata":{"name":"a"},"spec":{"unschedulable":true},"status":{"capacity":{"cpu":"4","memory":"8Gi"},"conditions":[{"type":"Ready","status":"True"}]}},
		{"metadata":{"name":"b"},"status":{"capacity":{"cpu":"4","memory":"8Gi"},"conditions":[{"type":"Ready","status":"True"}]}}]}`
	metricsOfA = `{"kind":"NodeMetricsList","apiVersion":"metrics.k8s.io/v1beta1","items":[
		{"metadata":{"name":"a"},"usage":{"cpu":"2000000000n","memory":"2097152Ki"}}]}`
)

func TestListNodesResponse(t *testing.T) {
	list := func(service *k8s.Service) gin.HandlerFunc { return NewNodeHandler(service).ListNodes }
	api := fakeAPI{"/api/v1/nodes": twoNodes, "/apis/metrics.k8s.io/v1beta1/nodes": metricsOfA}

	status, body := api.get(t, list)
	if status != http.StatusOK || body["count"] != 2.0 || body["podCountsAvailable"] != false || body["metricsAvailable"] != true {
		t.Fatalf("got %d %v", status, body)
	}
	a, b := body["nodes"].([]any)[0].(map[string]any), body["nodes"].([]any)[1].(map[string]any)
	if a["cpuUsage"] != 2000.0 || a["cpuUsagePercent"] != 50.0 || a["memoryUsagePercent"] != 25.0 || a["unschedulable"] != true {
		t.Errorf("node a = %v", a)
	}
	for _, field := range []string{"podCount", "cpuUsage", "cpuUsagePercent", "memoryUsage", "memoryUsagePercent"} {
		if value, sent := b[field]; sent {
			t.Errorf("node b has %s = %v, want it left out", field, value)
		}
	}

	if status, body := (fakeAPI{}).get(t, list); status != http.StatusForbidden || body["error"] != CodeForbidden {
		t.Errorf("without nodes: got %d %v, want 403", status, body)
	}
}

func TestDashboardStatsResponse(t *testing.T) {
	stats := func(service *k8s.Service) gin.HandlerFunc { return NewDashboardHandler(service).GetStats }

	status, body := fakeAPI{"/api/v1/nodes": twoNodes, "/apis/metrics.k8s.io/v1beta1/nodes": metricsOfA}.get(t, stats)
	if status != http.StatusOK || body["nodesWithMetrics"] != 1.0 {
		t.Fatalf("got %d %v", status, body)
	}
	// Half of node a, not a quarter of the cluster: node b reports nothing.
	if want := map[string]any{"usage": "2000m", "capacity": "4000m", "percentage": 50.0}; !reflect.DeepEqual(body["cpu"], want) {
		t.Errorf("cpu = %v, want %v", body["cpu"], want)
	}
	if want := []any{"namespaces", "accessGrants"}; !reflect.DeepEqual(body["unavailable"], want) || !reflect.DeepEqual(body["forbidden"], want) {
		t.Errorf("unavailable = %v, forbidden = %v, want %v", body["unavailable"], body["forbidden"], want)
	}

	status, body = fakeAPI{"/api/v1/namespaces": `{"kind":"NamespaceList","apiVersion":"v1","items":[{"metadata":{"name":"shop"}}]}`}.get(t, stats)
	if status != http.StatusOK || body["namespaceCount"] != 1.0 || body["cpu"] != nil {
		t.Fatalf("got %d %v", status, body)
	}
	if health := body["clusterHealth"].(map[string]any); health["status"] != "Unknown" {
		t.Errorf("health = %v, want Unknown when nodes cannot be listed", health)
	}
}

func TestAccessStats(t *testing.T) {
	now := time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)
	account := func(expiresAt string) corev1.ServiceAccount {
		return corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{AnnotationExpiresAt: expiresAt}}}
	}
	got := accessStats([]corev1.ServiceAccount{
		{}, account("2030-01-01T01:00:00Z"), account("2030-01-03T00:00:00Z"), account("2029-12-31T00:00:00Z"), account("soon"),
	}, now)
	if want := (AccessStats{ActiveUsers: 3, ExpiringSoon: 1, Permanent: 1}); got != want {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func topologyFixture() *k8s.TopologyResources {
	meta := func(name, owner, ownerKind string) metav1.ObjectMeta {
		object := metav1.ObjectMeta{Name: name, Namespace: "shop", Labels: map[string]string{"app": "web"}}
		if owner != "" {
			object.OwnerReferences = []metav1.OwnerReference{{Kind: ownerKind, Name: owner}}
		}
		return object
	}
	ingress := networkingv1.Ingress{ObjectMeta: meta("shop", "", "")}
	for _, service := range []string{"web", "gone"} {
		ingress.Spec.Rules = append(ingress.Spec.Rules, networkingv1.IngressRule{IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{
			Paths: []networkingv1.HTTPIngressPath{{Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: service}}}},
		}}})
	}
	service := func(name string) corev1.Service {
		return corev1.Service{ObjectMeta: meta(name, "", ""), Spec: corev1.ServiceSpec{Selector: map[string]string{"app": "web"}}}
	}
	return &k8s.TopologyResources{
		Ingresses:   []networkingv1.Ingress{ingress},
		Services:    []corev1.Service{service("web"), service("api")},
		Deployments: []appsv1.Deployment{{ObjectMeta: meta("web", "", "")}},
		Pods: []corev1.Pod{
			{ObjectMeta: meta("web-1-b", "web-1", "ReplicaSet")},
			{ObjectMeta: meta("web-1-a", "web-1", "ReplicaSet")},
			{ObjectMeta: meta("orphan", "removed", "ReplicaSet")},
		},
		ReplicaSets:  []appsv1.ReplicaSet{{ObjectMeta: meta("web-1", "web", "Deployment")}, {ObjectMeta: meta("bare", "", "")}},
		Availability: k8s.Availability{Unavailable: []string{}, Forbidden: []string{}},
	}
}

func TestBuildTopologyIsSorted(t *testing.T) {
	resources := topologyFixture()
	first := buildTopology(resources)

	var nodes, edges []string
	for _, node := range first.Nodes {
		nodes = append(nodes, node.ID)
	}
	for _, edge := range first.Edges {
		edges = append(edges, edge.Source+" > "+edge.Target)
	}
	if want := []string{"ingress-shop", "service-api", "service-web", "deployment-web", "pod-orphan", "pod-web-1-a", "pod-web-1-b"}; !slices.Equal(nodes, want) {
		t.Errorf("nodes = %v, want %v", nodes, want)
	}
	if want := []string{
		"deployment-web > pod-web-1-a", "deployment-web > pod-web-1-b",
		"ingress-shop > service-gone", "ingress-shop > service-web",
		"service-api > pod-orphan", "service-api > pod-web-1-a", "service-api > pod-web-1-b",
		"service-web > pod-orphan", "service-web > pod-web-1-a", "service-web > pod-web-1-b",
	}; !slices.Equal(edges, want) {
		t.Errorf("edges =\n%s\nwant\n%s", strings.Join(edges, "\n"), strings.Join(want, "\n"))
	}

	slices.Reverse(resources.Services)
	slices.Reverse(resources.Pods)
	slices.Reverse(resources.ReplicaSets)
	if !reflect.DeepEqual(buildTopology(resources), first) {
		t.Error("the order the cluster lists resources in changed the graph")
	}
}

func TestTopologyResponseNamesWhatItCouldNotList(t *testing.T) {
	topology := func(service *k8s.Service) gin.HandlerFunc { return NewTopologyHandler(service).GetTopology }
	status, body := fakeAPI{
		"/api/v1/namespaces/shop/pods":              `{"kind":"PodList","apiVersion":"v1","items":[{"metadata":{"name":"web-1","namespace":"shop"}}]}`,
		"/apis/apps/v1/namespaces/shop/deployments": `{"kind":"DeploymentList","apiVersion":"apps/v1","items":[]}`,
	}.get(t, topology)
	want := []any{"ingresses", "services", "replicaSets"}
	if status != http.StatusOK || !reflect.DeepEqual(body["unavailable"], want) || !reflect.DeepEqual(body["forbidden"], want) {
		t.Errorf("got %d %v, want %v unavailable", status, body, want)
	}
	if nodes := body["nodes"].([]any); len(nodes) != 1 {
		t.Errorf("nodes = %v, want the pod", nodes)
	}

	if status, body := (fakeAPI{}).get(t, topology); status != http.StatusForbidden || body["error"] != CodeForbidden {
		t.Errorf("nothing listable: got %d %v, want 403", status, body)
	}
}

func TestDashboardUsageIgnoresMetricsOfRemovedNodes(t *testing.T) {
	usage := corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1")}
	cpu, memory, reporting := clusterUsage([]corev1.Node{{ObjectMeta: metav1.ObjectMeta{Name: "a"}}}, k8s.NodeUsage{"removed": usage})
	if cpu != nil || memory != nil || reporting != 0 {
		t.Errorf("got %v, %v from %d nodes, want nothing", cpu, memory, reporting)
	}
}
