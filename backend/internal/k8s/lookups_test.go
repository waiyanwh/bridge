package k8s

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// failList makes listing a resource fail: with 403 when err is nil.
func failList(clientset *fake.Clientset, resource string, err error) {
	if err == nil {
		err = apierrors.NewForbidden(schema.GroupResource{Resource: resource}, "", errors.New("fake: not allowed"))
	}
	clientset.PrependReactor("list", resource, func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, err
	})
}

func countActions(clientset *fake.Clientset) map[string]int {
	counts := map[string]int{}
	for _, action := range clientset.Actions() {
		counts[action.GetVerb()+" "+action.GetResource().Resource]++
	}
	return counts
}

func inNamespace(name string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Name: name, Namespace: testNamespace}
}

func resources(cpu, memory string) corev1.ResourceList {
	return corev1.ResourceList{corev1.ResourceCPU: resource.MustParse(cpu), corev1.ResourceMemory: resource.MustParse(memory)}
}

func noMetrics(context.Context) (NodeUsage, error) {
	return nil, errors.New("fake: the server could not find the requested resource")
}

func testNode(name string) *corev1.Node {
	return &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{Name: name},
		Status:     corev1.NodeStatus{Capacity: resources("4", "8Gi"), Allocatable: resources("4", "8Gi")},
	}
}

func podOn(node, name string, phase corev1.PodPhase) *corev1.Pod {
	return &corev1.Pod{ObjectMeta: inNamespace(name), Spec: corev1.PodSpec{NodeName: node}, Status: corev1.PodStatus{Phase: phase}}
}

func TestTopologyListsEveryKindOnce(t *testing.T) {
	clientset := fake.NewSimpleClientset()
	for i := range 40 {
		rs := &appsv1.ReplicaSet{ObjectMeta: inNamespace(fmt.Sprintf("web-%d", i))}
		pod := &corev1.Pod{ObjectMeta: inNamespace(fmt.Sprintf("web-%d-x", i))}
		pod.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", Name: rs.Name}}
		for _, object := range []runtime.Object{rs, pod} {
			if err := clientset.Tracker().Add(object); err != nil {
				t.Fatal(err)
			}
		}
	}

	got, err := ListTopologyResources(context.Background(), clientset, testNamespace)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Pods) != 40 || len(got.ReplicaSets) != 40 {
		t.Fatalf("got %d pods and %d ReplicaSets, want 40 of each", len(got.Pods), len(got.ReplicaSets))
	}
	if got.Unavailable == nil || got.Forbidden == nil || len(got.Unavailable) != 0 {
		t.Errorf("availability = %+v, want two empty lists", got.Availability)
	}
	counts := countActions(clientset)
	for _, kind := range []string{"ingresses", "services", "deployments", "pods", "replicasets"} {
		if counts["list "+kind] != 1 {
			t.Errorf("%s were listed %d times, want once", kind, counts["list "+kind])
		}
	}
	if len(clientset.Actions()) != 5 {
		t.Errorf("made %d requests, want 5: %v", len(clientset.Actions()), counts)
	}
}

func TestTopologyReportsKindsThatCannotBeListed(t *testing.T) {
	clientset := fake.NewSimpleClientset(&networkingv1.Ingress{ObjectMeta: inNamespace("shop")})
	failList(clientset, "services", nil)
	failList(clientset, "replicasets", nil)
	failList(clientset, "pods", errors.New("fake: timeout"))

	got, err := ListTopologyResources(context.Background(), clientset, testNamespace)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{TopologyServices, TopologyPods, TopologyReplicaSets}; !slices.Equal(got.Unavailable, want) {
		t.Errorf("unavailable = %v, want %v", got.Unavailable, want)
	}
	if want := []string{TopologyServices, TopologyReplicaSets}; !slices.Equal(got.Forbidden, want) {
		t.Errorf("forbidden = %v, want %v", got.Forbidden, want)
	}
	if len(got.Ingresses) != 1 {
		t.Errorf("the ingress that could be listed is missing")
	}
}

func TestTopologyFailsWhenNothingItDrawsCanBeListed(t *testing.T) {
	clientset := fake.NewSimpleClientset() // ReplicaSets can still be listed
	for _, kind := range []string{"ingresses", "services", "deployments", "pods"} {
		failList(clientset, kind, nil)
	}
	if _, err := ListTopologyResources(context.Background(), clientset, testNamespace); !apierrors.IsForbidden(err) {
		t.Fatalf("got %v, want the forbidden error", err)
	}
}

func TestListNodesCountsOnlyPodsThatOccupyTheNode(t *testing.T) {
	clientset := fake.NewSimpleClientset(testNode("a"), testNode("b"),
		podOn("a", "running", corev1.PodRunning), podOn("a", "pending", corev1.PodPending), podOn("a", "lost", corev1.PodUnknown),
		podOn("a", "done", corev1.PodSucceeded), podOn("a", "failed", corev1.PodFailed), podOn("", "unscheduled", corev1.PodPending))

	got, err := listNodes(context.Background(), clientset, noMetrics)
	if err != nil {
		t.Fatal(err)
	}
	if !got.PodCountsAvailable || *got.Nodes[0].PodCount != 3 || *got.Nodes[1].PodCount != 0 {
		t.Errorf("pod counts = %v and %v, want 3 and 0", *got.Nodes[0].PodCount, *got.Nodes[1].PodCount)
	}
}

func TestListNodesWithoutPodsOrMetrics(t *testing.T) {
	cordoned := testNode("a")
	cordoned.Spec.Unschedulable = true
	clientset := fake.NewSimpleClientset(cordoned, testNode("b"))
	failList(clientset, "pods", nil)

	got, err := listNodes(context.Background(), clientset, noMetrics)
	if err != nil {
		t.Fatalf("nodes must be listed although pods are forbidden: %v", err)
	}
	if len(got.Nodes) != 2 || got.PodCountsAvailable || got.MetricsAvailable {
		t.Fatalf("got %+v", got)
	}
	for _, node := range got.Nodes {
		if node.PodCount != nil || node.CPUUsage != nil || node.CPUUsagePercent != nil || node.MemoryUsage != nil || node.MemoryUsagePercent != nil {
			t.Errorf("node %s has figures nobody measured: %+v", node.Name, node)
		}
	}
	if !got.Nodes[0].Unschedulable || got.Nodes[1].Unschedulable {
		t.Error("unschedulable does not follow spec.unschedulable")
	}
}

func TestListNodesReportsMeasuredUsage(t *testing.T) {
	clientset := fake.NewSimpleClientset(testNode("a"), testNode("silent"))
	got, err := listNodes(context.Background(), clientset, func(context.Context) (NodeUsage, error) {
		return NodeUsage{"a": resources("1500m", "2Gi"), "gone": resources("1", "1Gi")}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	a, silent := got.Nodes[0], got.Nodes[1]
	if !got.MetricsAvailable || a.CPUUsage == nil || a.MemoryUsage == nil {
		t.Fatalf("no usage for a: %+v", a)
	}
	if *a.CPUUsage != 1500 || *a.CPUUsagePercent != 38 || *a.MemoryUsage != 2<<30 || *a.MemoryUsagePercent != 25 {
		t.Errorf("usage = %d (%d%%), %d (%d%%)", *a.CPUUsage, *a.CPUUsagePercent, *a.MemoryUsage, *a.MemoryUsagePercent)
	}
	if silent.CPUUsagePercent != nil || silent.MemoryUsagePercent != nil {
		t.Error("a node without metrics must have no usage")
	}
}

func TestListNodesFailsWithoutNodes(t *testing.T) {
	clientset := fake.NewSimpleClientset()
	failList(clientset, "nodes", nil)
	// Waits for its context: the request must not be held up by metrics nobody will see.
	waiting := func(ctx context.Context) (NodeUsage, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	if _, err := listNodes(context.Background(), clientset, waiting); !apierrors.IsForbidden(err) {
		t.Fatalf("got %v, want the forbidden error", err)
	}
}

func TestOverviewReportsKindsThatCannotBeListed(t *testing.T) {
	clientset := fake.NewSimpleClientset(testNode("a"))
	failList(clientset, "namespaces", nil)
	failList(clientset, "serviceaccounts", errors.New("fake: timeout"))

	got, err := listOverviewResources(context.Background(), clientset, noMetrics)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{OverviewNamespaces, OverviewAccessGrants}; !slices.Equal(got.Unavailable, want) {
		t.Errorf("unavailable = %v, want %v", got.Unavailable, want)
	}
	if want := []string{OverviewNamespaces}; !slices.Equal(got.Forbidden, want) {
		t.Errorf("forbidden = %v, want %v", got.Forbidden, want)
	}
	if len(got.Nodes) != 1 {
		t.Errorf("got %d nodes, want 1", len(got.Nodes))
	}
}

func TestOverviewFailsOnlyWhenTheClusterDoesNotAnswer(t *testing.T) {
	forbidden := fake.NewSimpleClientset(&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "shop"}})
	failList(forbidden, "nodes", nil)
	got, err := listOverviewResources(context.Background(), forbidden, noMetrics)
	if err != nil || !slices.Equal(got.Unavailable, []string{OverviewNodes}) || len(got.Namespaces) != 1 {
		t.Errorf("forbidden nodes: got %+v, %v", got, err)
	}

	expired := fake.NewSimpleClientset()
	failList(expired, "nodes", apierrors.NewUnauthorized("fake: expired"))
	if _, err := listOverviewResources(context.Background(), expired, noMetrics); !apierrors.IsUnauthorized(err) {
		t.Errorf("got %v, want the unauthorized error", err)
	}
}
