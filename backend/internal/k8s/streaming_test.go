package k8s

import (
	"context"
	"sort"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

func testPod(name string, labels map[string]string, containers ...string) *corev1.Pod {
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: testNamespace, Labels: labels}}
	for _, container := range containers {
		pod.Spec.Containers = append(pod.Spec.Containers, corev1.Container{Name: container})
	}
	return pod
}

func podNames(pods []corev1.Pod) string {
	names := make([]string, 0, len(pods))
	for _, pod := range pods {
		names = append(names, pod.Name)
	}
	sort.Strings(names)
	return strings.Join(names, ",")
}

func TestDefaultContainerName(t *testing.T) {
	ctx := context.Background()
	clientset := fake.NewSimpleClientset(
		testPod("web-0", nil, "app", "sidecar"),
		testPod("empty", nil),
	)

	name, err := DefaultContainerName(ctx, clientset, testNamespace, "web-0")
	if err != nil || name != "app" {
		t.Fatalf("name=%q err=%v, want the first container", name, err)
	}

	if _, err := DefaultContainerName(ctx, clientset, testNamespace, "empty"); err == nil {
		t.Fatal("a pod without containers must be an error, not an index out of range")
	}

	// The API error stays recognisable through the wrapping, so the handler
	// can answer 404 instead of 500.
	_, err = DefaultContainerName(ctx, clientset, testNamespace, "missing")
	if !apierrors.IsNotFound(err) {
		t.Fatalf("error = %v, want NotFound", err)
	}
}

func TestListWorkloadPods(t *testing.T) {
	ctx := context.Background()
	webLabels := map[string]string{"app": "web"}
	selector := &metav1.LabelSelector{MatchLabels: webLabels}

	objects := []runtime.Object{
		testPod("web-1", webLabels, "app"),
		testPod("web-2", webLabels, "app"),
		testPod("db-0", map[string]string{"app": "db"}, "app"),
		testPod("unlabelled", nil, "app"),
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: testNamespace}, Spec: appsv1.DeploymentSpec{Selector: selector}},
		&appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: testNamespace}, Spec: appsv1.StatefulSetSpec{Selector: selector}},
		&appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: testNamespace}, Spec: appsv1.DaemonSetSpec{Selector: selector}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "no-selector", Namespace: testNamespace}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "empty-selector", Namespace: testNamespace}, Spec: appsv1.DeploymentSpec{Selector: &metav1.LabelSelector{}}},
	}
	clientset := fake.NewSimpleClientset(objects...)

	for _, workloadType := range []string{"deployment", "statefulset", "daemonset"} {
		pods, err := ListWorkloadPods(ctx, clientset, testNamespace, workloadType, "web")
		if err != nil {
			t.Fatalf("%s: %v", workloadType, err)
		}
		if got := podNames(pods); got != "web-1,web-2" {
			t.Fatalf("%s: pods = %s, want web-1,web-2", workloadType, got)
		}
	}

	// A nil selector used to be dereferenced, and an empty one lists every
	// pod in the namespace: the logs of unrelated workloads.
	for _, name := range []string{"no-selector", "empty-selector"} {
		pods, err := ListWorkloadPods(ctx, clientset, testNamespace, "deployment", name)
		if err == nil {
			t.Fatalf("%s: got pods %s, want an error", name, podNames(pods))
		}
	}

	if _, err := ListWorkloadPods(ctx, clientset, testNamespace, "deployment", "missing"); !apierrors.IsNotFound(err) {
		t.Fatalf("missing deployment: error = %v, want NotFound", err)
	}

	// Any other type: the name is the label selector itself.
	pods, err := ListWorkloadPods(ctx, clientset, testNamespace, "selector", "app=db")
	if err != nil || podNames(pods) != "db-0" {
		t.Fatalf("selector fallback: pods=%s err=%v", podNames(pods), err)
	}
}

func TestNewPodExecutorNeedsAConnection(t *testing.T) {
	if _, err := NewPodExecutor(ActiveClient{}, testNamespace, "web-0", "app", []string{"sh"}); err == nil {
		t.Fatal("an empty connection snapshot must be refused, not dereferenced")
	}
}
