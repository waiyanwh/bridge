package k8s

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func objectMeta(namespace, name string, labels map[string]string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Namespace: namespace, Name: name, Labels: labels, CreationTimestamp: metav1.NewTime(time.Now().Add(-2 * time.Hour))}
}

func forbid(clientset *fake.Clientset, resources ...string) {
	clientset.PrependReactor("list", "*", func(action k8stesting.Action) (bool, runtime.Object, error) {
		name := action.GetResource().Resource
		if slices.Contains(resources, name) {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: name}, "", errors.New("no"))
		}
		return false, nil, nil
	})
}

func toJSON(t *testing.T, value any) string {
	t.Helper()
	text, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(text)
}

func TestWorkloads(t *testing.T) {
	ctx, web := context.Background(), map[string]string{"app": "web"}
	template := corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "c", Image: "web:1"}}}}
	ownedBy := func(name string) []metav1.OwnerReference {
		return []metav1.OwnerReference{{Kind: "CronJob", Name: name}}
	}
	replicas := int32(3)
	job := func(name string, age time.Duration, owner string) *batchv1.Job {
		j := &batchv1.Job{ObjectMeta: objectMeta("shop", name, nil), Spec: batchv1.JobSpec{Template: template, Selector: &metav1.LabelSelector{MatchLabels: web}}}
		j.CreationTimestamp = metav1.NewTime(time.Now().Add(-age))
		if owner != "" {
			j.OwnerReferences = ownedBy(owner)
		}
		return j
	}
	failed := job("nightly-1", 3*time.Hour, "nightly")
	failed.Status = batchv1.JobStatus{Failed: 4, Conditions: []batchv1.JobCondition{{Type: batchv1.JobFailed, Status: corev1.ConditionTrue, Reason: "BackoffLimitExceeded"}}}
	clientset := fake.NewClientset(
		&appsv1.Deployment{ObjectMeta: objectMeta("shop", "web", nil), Spec: appsv1.DeploymentSpec{Replicas: &replicas, Selector: &metav1.LabelSelector{MatchLabels: web}, Template: template},
			Status: appsv1.DeploymentStatus{ReadyReplicas: 1, Conditions: []appsv1.DeploymentCondition{{Type: "Available", Status: "False", Reason: "MinimumReplicasUnavailable"}}}},
		&appsv1.Deployment{ObjectMeta: objectMeta("other", "bare", nil)}, // no replicas, no selector
		&appsv1.StatefulSet{ObjectMeta: objectMeta("shop", "db", nil), Spec: appsv1.StatefulSetSpec{Template: template}},
		&appsv1.DaemonSet{ObjectMeta: objectMeta("shop", "agent", nil), Status: appsv1.DaemonSetStatus{DesiredNumberScheduled: 2, NumberReady: 1}},
		&batchv1.CronJob{ObjectMeta: objectMeta("shop", "nightly", nil)},
		failed, job("nightly-2", time.Hour, "nightly"), job("other", time.Hour, "weekly"),
		&corev1.Pod{ObjectMeta: objectMeta("shop", "web-1", web)}, &corev1.Pod{ObjectMeta: objectMeta("shop", "db-1", map[string]string{"app": "db"})},
		&corev1.Pod{ObjectMeta: objectMeta("other", "web-1", web)},
	)

	list, err := ListWorkloads(ctx, clientset, "shop")
	if err != nil || len(list.Deployments) != 1 || len(list.StatefulSets) != 1 || len(list.DaemonSets) != 1 || len(list.Jobs) != 3 || len(list.CronJobs) != 1 {
		t.Fatalf("list = %+v, %v", list, err)
	}
	if d := list.Deployments[0]; d.Replicas != "1/3" || d.DesiredCount != 3 || !slices.Equal(d.Images, []string{"web:1"}) || d.Selector["app"] != "web" || d.Age != "2h" {
		t.Errorf("deployment = %+v", d)
	}
	list, err = ListWorkloads(ctx, clientset, "", WorkloadDeployment)
	if err != nil || len(list.Deployments) != 2 || strings.Contains(toJSON(t, list), "jobs") {
		t.Errorf("list = %+v, %v", list, err)
	}
	if list, err = ListWorkloads(ctx, clientset, "empty", WorkloadJob); err != nil || !strings.Contains(toJSON(t, list), `"jobs":[]`) {
		t.Errorf("no jobs = %s, %v", toJSON(t, list), err)
	}

	detail, err := GetWorkload(ctx, clientset, "shop", WorkloadDeployment, "web")
	if err != nil || len(detail.Pods) != 1 || detail.Pods[0].Name != "web-1" || len(detail.Conditions) != 1 || detail.Conditions[0].Reason != "MinimumReplicasUnavailable" {
		t.Errorf("deployment = %+v, %v", detail, err)
	}
	// Without a selector it owns no pods, rather than all of the namespace.
	detail, err = GetWorkload(ctx, clientset, "other", WorkloadDeployment, "bare")
	if err != nil || detail.Pods != nil || !slices.Equal(detail.Unavailable, []string{"pods"}) {
		t.Errorf("no selector = %+v, %v", detail, err)
	}
	detail, err = GetWorkload(ctx, clientset, "shop", WorkloadCronJob, "nightly")
	if err != nil || len(detail.Jobs) != 2 || detail.Jobs[0].Name != "nightly-2" || detail.Jobs[1].Status != "Failed" || detail.Jobs[1].CronJob != "nightly" {
		t.Errorf("cron job = %+v, %v", detail, err)
	}
	for _, kind := range WorkloadKinds() {
		if _, err := GetWorkload(ctx, clientset, "shop", kind, "missing"); !apierrors.IsNotFound(err) {
			t.Errorf("%s: err = %v", kind, err)
		}
	}

	forbid(clientset, "jobs", "cronjobs")
	list, err = ListWorkloads(ctx, clientset, "shop")
	if err != nil || len(list.Deployments) != 1 || list.Jobs != nil || !slices.Equal(list.Forbidden, []string{"job", "cronjob"}) {
		t.Errorf("partly forbidden = %+v, %v", list, err)
	}
	if _, err := ListWorkloads(ctx, clientset, "shop", WorkloadJob); !apierrors.IsForbidden(err) {
		t.Errorf("err = %v", err)
	}
}

func TestListEvents(t *testing.T) {
	event := func(name, kind, object, eventType string, age time.Duration) *corev1.Event {
		return &corev1.Event{ObjectMeta: objectMeta("shop", name, nil), Type: eventType, Reason: name,
			InvolvedObject: corev1.ObjectReference{Kind: kind, Name: object}, LastTimestamp: metav1.NewTime(time.Now().Add(-age))}
	}
	newest := event("newest", "Pod", "web-1", "Warning", 0)
	newest.LastTimestamp, newest.EventTime = metav1.Time{}, metav1.NowMicro()
	clientset := fake.NewClientset(event("old", "Pod", "web-1", "Normal", time.Hour), newest, event("mid", "Deployment", "web", "Warning", time.Minute))
	for _, test := range []struct {
		filter EventFilter
		want   []string
	}{
		{EventFilter{}, []string{"newest", "mid", "old"}},
		{EventFilter{WarningsOnly: true}, []string{"newest", "mid"}},
		{EventFilter{ObjectKind: "Pod", ObjectName: "web-1"}, []string{"newest", "old"}},
	} {
		events, err := ListEvents(context.Background(), clientset, "shop", test.filter)
		reasons := convertAll(events, func(e *EventInfo) string { return e.Reason })
		if err != nil || !slices.Equal(reasons, test.want) {
			t.Errorf("%+v: %v, %v", test.filter, reasons, err)
		}
	}
	var selectors []string
	for _, action := range clientset.Actions() {
		selectors = append(selectors, action.(k8stesting.ListAction).GetListRestrictions().Fields.String())
	}
	if want := []string{"", "type=Warning", "involvedObject.kind=Pod,involvedObject.name=web-1"}; !slices.Equal(selectors, want) {
		t.Errorf("selectors = %q", selectors)
	}
}

func TestListSecretKeysHasNoValues(t *testing.T) {
	const value = "hunter2-value"
	clientset := fake.NewClientset(&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "db",
		Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": value}},
		Type: "Opaque", Data: map[string][]byte{"password": []byte(value), "empty": {}}, StringData: map[string]string{"x": value}})
	secrets, err := ListSecretKeys(context.Background(), clientset, "")
	if err != nil || len(secrets) != 1 || !slices.Equal(secrets[0].Keys, []string{"empty", "password"}) || secrets[0].KeySizes["password"] != len(value) {
		t.Fatalf("secrets = %+v, %v", secrets, err)
	}
	text := toJSON(t, secrets)
	if strings.Contains(text, value) || strings.Contains(text, base64.StdEncoding.EncodeToString([]byte(value))) {
		t.Errorf("a value is in %s", text)
	}
}

func TestListStorage(t *testing.T) {
	class := "gp3"
	volume := func(name, namespace string) *corev1.PersistentVolume {
		return &corev1.PersistentVolume{ObjectMeta: objectMeta("", name, nil), Spec: corev1.PersistentVolumeSpec{ClaimRef: &corev1.ObjectReference{Namespace: namespace, Name: "data"}}}
	}
	clientset := fake.NewClientset(
		&corev1.PersistentVolumeClaim{ObjectMeta: objectMeta("shop", "data", nil), Spec: corev1.PersistentVolumeClaimSpec{StorageClassName: &class, AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
			Resources: corev1.VolumeResourceRequirements{Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("10Gi")}}}},
		volume("mine", "shop"), volume("theirs", "other"),
		&storagev1.StorageClass{ObjectMeta: metav1.ObjectMeta{Name: "gp3", Annotations: map[string]string{"storageclass.kubernetes.io/is-default-class": "true"}}, Provisioner: "ebs"},
	)
	list, err := ListStorage(context.Background(), clientset, "shop")
	if err != nil || len(list.PVCs) != 1 || list.PVCs[0].Capacity != "10Gi" || list.PVCs[0].AccessModes[0] != "RWO" ||
		len(list.PVs) != 1 || list.PVs[0].Claim != "shop/data" || len(list.StorageClasses) != 1 || !list.StorageClasses[0].IsDefault {
		t.Errorf("storage = %+v, %v", list, err)
	}
	if list, err = ListStorage(context.Background(), clientset, ""); err != nil || len(list.PVs) != 2 {
		t.Errorf("storage = %+v, %v", list, err)
	}
}

func TestGetNodeAndOverview(t *testing.T) {
	node := func(name string, ready corev1.ConditionStatus) *corev1.Node {
		return &corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: name}, Status: corev1.NodeStatus{
			Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: ready}},
			Capacity:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("2"), corev1.ResourceMemory: resource.MustParse("4Gi")},
		}}
	}
	pod := func(name, nodeName string, phase corev1.PodPhase) *corev1.Pod {
		return &corev1.Pod{ObjectMeta: objectMeta("shop", name, nil), Spec: corev1.PodSpec{NodeName: nodeName}, Status: corev1.PodStatus{Phase: phase}}
	}
	clientset := fake.NewClientset(node("a", "True"), node("b", "False"), pod("one", "a", "Running"), pod("done", "a", "Succeeded"), pod("two", "b", "Running"))
	readUsage := func(context.Context) (NodeUsage, error) {
		return NodeUsage{"a": {corev1.ResourceCPU: resource.MustParse("500m"), corev1.ResourceMemory: resource.MustParse("1Gi")}}, nil
	}
	detail, err := getNode(context.Background(), clientset, readUsage, "a")
	if err != nil || len(detail.Pods) != 2 || *detail.Node.PodCount != 1 || *detail.Node.CPUUsagePercent != 25 {
		t.Errorf("node = %+v, %v", detail, err)
	}
	if _, err := getNode(context.Background(), clientset, readUsage, "c"); !apierrors.IsNotFound(err) {
		t.Errorf("err = %v", err)
	}

	resources, err := listOverviewResources(context.Background(), clientset, readUsage)
	if err != nil {
		t.Fatal(err)
	}
	overview := summarizeCluster(resources)
	if overview.ClusterHealth != (ClusterHealth{"Degraded", 2, 1, 1}) || overview.CPU.Percentage != 25 || overview.Memory.Capacity != "4.0Gi" || overview.NodesWithMetrics != 1 {
		t.Errorf("overview = %+v", overview)
	}
	forbid(clientset, "nodes", "serviceaccounts")
	if resources, err = listOverviewResources(context.Background(), clientset, readUsage); err != nil {
		t.Fatal(err)
	}
	if overview = summarizeCluster(resources); overview.ClusterHealth.Status != "Unknown" || !slices.Equal(overview.Forbidden, []string{"nodes"}) {
		t.Errorf("overview = %+v", overview)
	}
}

// helmSecret stores a release the way Helm does.
func helmSecret(t *testing.T, name string, revision int, status release.Status) *corev1.Secret {
	t.Helper()
	content := toJSON(t, &release.Release{
		Name: name, Namespace: "shop", Version: revision,
		Info:   &release.Info{Status: status, Notes: "password: s3cr3t", Description: "bad Secret: s3cr3t"},
		Chart:  &chart.Chart{Metadata: &chart.Metadata{Name: "web", Version: "1.2.3", AppVersion: "9"}},
		Config: map[string]any{"password": "s3cr3t"}, Manifest: "kind: Secret # s3cr3t",
	})
	var packed bytes.Buffer
	writer := gzip.NewWriter(&packed)
	_, _ = writer.Write([]byte(content))
	_ = writer.Close()
	secret := &corev1.Secret{ObjectMeta: metav1.ObjectMeta{
		Namespace: "shop", Name: "sh.helm.release.v1." + name + ".v" + string(rune('0'+revision)),
		Labels: map[string]string{"owner": "helm", "name": name, "status": status.String()},
	}, Data: map[string][]byte{"release": []byte(base64.StdEncoding.EncodeToString(packed.Bytes()))}}
	return secret
}

func TestHelmReleasesHaveNoSecrets(t *testing.T) {
	ctx := context.Background()
	clientset := fake.NewClientset(
		helmSecret(t, "web", 1, release.StatusSuperseded), helmSecret(t, "web", 2, release.StatusDeployed), helmSecret(t, "web", 3, release.StatusFailed),
		helmSecret(t, "api", 1, release.StatusDeployed),
		&corev1.Secret{ObjectMeta: objectMeta("shop", "unrelated", nil)},
	)
	releases, err := ListHelmReleases(ctx, clientset, "")
	if err != nil || len(releases) != 2 || releases[0].Name != "api" || releases[1].Revision != 3 || releases[1].Status != "failed" || releases[1].ChartVersion != "1.2.3" {
		t.Errorf("releases = %+v, %v", releases, err)
	}
	history, err := ListHelmRevisions(ctx, clientset, "shop", "web")
	if err != nil || len(history) != 3 || history[0].Revision != 3 || history[2].Status != "superseded" || history[0].Chart != "web-1.2.3" {
		t.Errorf("history = %+v, %v", history, err)
	}
	if text := toJSON(t, releases) + toJSON(t, history); strings.Contains(text, "s3cr3t") {
		t.Errorf("a secret is in %s", text)
	}
	if _, err := ListHelmRevisions(ctx, clientset, "shop", "missing"); !apierrors.IsNotFound(err) {
		t.Errorf("err = %v", err)
	}
	for _, action := range clientset.Actions() {
		if action.GetVerb() != "list" {
			t.Errorf("Helm did %s", action.GetVerb())
		}
	}
	forbid(clientset, "secrets")
	if _, err := ListHelmReleases(ctx, clientset, ""); !apierrors.IsForbidden(err) {
		t.Errorf("err = %v", err)
	}
}

func TestReadableResourceLeavesOutSecrets(t *testing.T) {
	for _, kind := range ReadableKinds() {
		ref, namespaced, ok := ReadableResource(kind, "ns", "x")
		if !ok || ref.GVR.Resource == "secrets" || namespaced != (ref.Namespace == "ns") || !strings.HasPrefix(ref.GVR.Resource, kind[:3]) {
			t.Errorf("%s: %+v, %v, %v", kind, ref, namespaced, ok)
		}
	}
	for _, kind := range []string{"secret", "secrets", "Secret", "", "pods"} {
		if _, _, ok := ReadableResource(kind, "ns", "x"); ok {
			t.Errorf("%q can be read", kind)
		}
	}
}
