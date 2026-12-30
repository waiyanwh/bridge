package janitor

import (
	"context"
	"errors"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

var now = time.Date(2030, 6, 1, 12, 0, 0, 0, time.UTC)

func bridgeLabels() map[string]string {
	return map[string]string{LabelManagedBy: ManagedByBridge}
}

// grant returns the objects of one access grant. expiresAt is the raw
// annotation value; an empty string means a permanent grant.
func grant(namespace, base, expiresAt string, withSecret bool) []runtime.Object {
	var annotations map[string]string
	if expiresAt != "" {
		annotations = map[string]string{AnnotationExpiresAt: expiresAt}
	}
	objects := []runtime.Object{
		&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: base + "-sa", Namespace: namespace, Labels: bridgeLabels(), Annotations: annotations}},
		&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: base + "-role", Namespace: namespace, Labels: bridgeLabels(), Annotations: annotations}},
		&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: base + "-binding", Namespace: namespace, Labels: bridgeLabels(), Annotations: annotations}},
	}
	if withSecret {
		objects = append(objects, &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: base + "-token", Namespace: namespace, Labels: bridgeLabels()}})
	}
	return objects
}

func exists(t *testing.T, clientset *fake.Clientset, kind, namespace, name string) bool {
	t.Helper()
	ctx := context.Background()
	var err error
	switch kind {
	case "sa":
		_, err = clientset.CoreV1().ServiceAccounts(namespace).Get(ctx, name, metav1.GetOptions{})
	case "role":
		_, err = clientset.RbacV1().Roles(namespace).Get(ctx, name, metav1.GetOptions{})
	case "binding":
		_, err = clientset.RbacV1().RoleBindings(namespace).Get(ctx, name, metav1.GetOptions{})
	case "secret":
		_, err = clientset.CoreV1().Secrets(namespace).Get(ctx, name, metav1.GetOptions{})
	default:
		t.Fatalf("unknown kind %q", kind)
	}
	if err == nil {
		return true
	}
	if apierrors.IsNotFound(err) {
		return false
	}
	t.Fatalf("get %s %s/%s: %v", kind, namespace, name, err)
	return false
}

func grantExists(t *testing.T, clientset *fake.Clientset, namespace, base string) bool {
	t.Helper()
	return exists(t, clientset, "sa", namespace, base+"-sa") &&
		exists(t, clientset, "role", namespace, base+"-role") &&
		exists(t, clientset, "binding", namespace, base+"-binding")
}

func grantGone(t *testing.T, clientset *fake.Clientset, namespace, base string) bool {
	t.Helper()
	return !exists(t, clientset, "sa", namespace, base+"-sa") &&
		!exists(t, clientset, "role", namespace, base+"-role") &&
		!exists(t, clientset, "binding", namespace, base+"-binding") &&
		!exists(t, clientset, "secret", namespace, base+"-token")
}

func TestCleanupExpiredRemovesOnlyExpiredGrants(t *testing.T) {
	var objects []runtime.Object
	add := func(more []runtime.Object) { objects = append(objects, more...) }

	add(grant("team-a", "expired", now.Add(-time.Minute).Format(time.RFC3339), false))
	add(grant("team-b", "expired-with-secret", now.Add(-48*time.Hour).Format(time.RFC3339), true))
	add(grant("team-a", "expires-now", now.Format(time.RFC3339), false))
	add(grant("team-a", "expired-other-zone", now.Add(-time.Minute).In(time.FixedZone("plus7", 7*3600)).Format(time.RFC3339), false))
	add(grant("team-a", "active", now.Add(time.Minute).Format(time.RFC3339), false))
	add(grant("team-a", "active-other-zone", now.Add(time.Minute).In(time.FixedZone("minus8", -8*3600)).Format(time.RFC3339), false))
	add(grant("team-a", "permanent", "", true))
	add(grant("team-a", "malformed", "next tuesday", false))
	add(grant("team-a", "wrong-layout", "2020-01-01 00:00:00", false))
	add(grant("team-a", "date-only", "2020-01-01", false))

	// An expired, Bridge-labelled ServiceAccount that is not named like a grant.
	objects = append(objects, &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{
		Name: "legacy", Namespace: "team-a", Labels: bridgeLabels(),
		Annotations: map[string]string{AnnotationExpiresAt: now.Add(-time.Hour).Format(time.RFC3339)},
	}})
	objects = append(objects, &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "legacy-role", Namespace: "team-a", Labels: bridgeLabels()}})

	// Not managed by Bridge at all, although the annotation says it expired.
	objects = append(objects, &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{
		Name: "foreign-sa", Namespace: "team-a",
		Annotations: map[string]string{AnnotationExpiresAt: now.Add(-time.Hour).Format(time.RFC3339)},
	}})
	objects = append(objects, &rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "foreign-role", Namespace: "team-a"}})

	clientset := fake.NewSimpleClientset(objects...)

	cleaned, err := CleanupExpired(context.Background(), clientset, now, always)
	if err != nil {
		t.Fatalf("CleanupExpired: %v", err)
	}
	if cleaned != 4 {
		t.Fatalf("cleaned = %d, want 4", cleaned)
	}

	for _, g := range []struct{ ns, base string }{
		{"team-a", "expired"}, {"team-b", "expired-with-secret"}, {"team-a", "expires-now"}, {"team-a", "expired-other-zone"},
	} {
		if !grantGone(t, clientset, g.ns, g.base) {
			t.Errorf("expired grant %s/%s was not removed completely", g.ns, g.base)
		}
	}
	for _, base := range []string{"active", "active-other-zone", "permanent", "malformed", "wrong-layout", "date-only"} {
		if !grantExists(t, clientset, "team-a", base) {
			t.Errorf("grant %q must not be removed", base)
		}
	}
	if !exists(t, clientset, "secret", "team-a", "permanent-token") {
		t.Error("the permanent grant's token Secret was removed")
	}
	if !exists(t, clientset, "sa", "team-a", "legacy") || !exists(t, clientset, "role", "team-a", "legacy-role") {
		t.Error("objects of a ServiceAccount that is not named like a grant were removed")
	}
	if !exists(t, clientset, "sa", "team-a", "foreign-sa") || !exists(t, clientset, "role", "team-a", "foreign-role") {
		t.Error("objects that are not managed by Bridge were removed")
	}

	// A second pass has nothing left to do.
	cleaned, err = CleanupExpired(context.Background(), clientset, now, always)
	if err != nil || cleaned != 0 {
		t.Fatalf("second pass: cleaned=%d err=%v, want 0 and nil", cleaned, err)
	}
}

// Before the fix the Role, RoleBinding and Secret were deleted by derived
// name without checking that they belong to Bridge.
func TestCleanupExpiredLeavesUnmanagedObjectsWithDerivedNames(t *testing.T) {
	expired := now.Add(-time.Hour).Format(time.RFC3339)
	clientset := fake.NewSimpleClientset(
		&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{
			Name: "dev-sa", Namespace: "team-a", Labels: bridgeLabels(),
			Annotations: map[string]string{AnnotationExpiresAt: expired},
		}},
		&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "dev-role", Namespace: "team-a"}},
		&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "dev-binding", Namespace: "team-a"}},
		&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "dev-token", Namespace: "team-a"}},
	)

	cleaned, err := CleanupExpired(context.Background(), clientset, now, always)
	if err != nil || cleaned != 1 {
		t.Fatalf("cleaned=%d err=%v, want 1 and nil", cleaned, err)
	}
	if exists(t, clientset, "sa", "team-a", "dev-sa") {
		t.Error("the expired ServiceAccount was not removed")
	}
	for kind, name := range map[string]string{"role": "dev-role", "binding": "dev-binding", "secret": "dev-token"} {
		if !exists(t, clientset, kind, "team-a", name) {
			t.Errorf("%s %s is not managed by Bridge but was deleted", kind, name)
		}
	}
}

func TestCleanupExpiredReportsFailures(t *testing.T) {
	var objects []runtime.Object
	objects = append(objects, grant("team-a", "stuck", now.Add(-time.Hour).Format(time.RFC3339), false)...)
	objects = append(objects, grant("team-a", "fine", now.Add(-time.Hour).Format(time.RFC3339), false)...)
	clientset := fake.NewSimpleClientset(objects...)

	refuse := true
	clientset.PrependReactor("delete", "rolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if refuse && action.(k8stesting.DeleteAction).GetName() == "stuck-binding" {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "rbac.authorization.k8s.io", Resource: "rolebindings"}, "stuck-binding", errors.New("fake: not allowed"))
		}
		return false, nil, nil
	})

	cleaned, err := CleanupExpired(context.Background(), clientset, now, always)
	if err == nil {
		t.Fatal("CleanupExpired reported success although a deletion failed")
	}
	if cleaned != 1 {
		t.Fatalf("cleaned = %d, want 1 (only the grant that was removed completely)", cleaned)
	}
	if !grantGone(t, clientset, "team-a", "fine") {
		t.Error("a failure for one grant stopped the cleanup of another")
	}
	if !exists(t, clientset, "binding", "team-a", "stuck-binding") {
		t.Error("the RoleBinding whose deletion failed should still exist")
	}
	if !exists(t, clientset, "sa", "team-a", "stuck-sa") {
		t.Fatal("the ServiceAccount was deleted although the RoleBinding is still there; no later pass can find the grant")
	}

	// Once the deletion is possible, the next pass removes the rest.
	refuse = false
	cleaned, err = CleanupExpired(context.Background(), clientset, now, always)
	if err != nil || cleaned != 1 {
		t.Fatalf("next pass: cleaned=%d err=%v, want 1 and nil", cleaned, err)
	}
	if !grantGone(t, clientset, "team-a", "stuck") {
		t.Error("the next pass left objects of the grant behind")
	}
}

func TestCleanupExpiredListError(t *testing.T) {
	clientset := fake.NewSimpleClientset(grant("team-a", "expired", now.Add(-time.Hour).Format(time.RFC3339), false)...)
	clientset.PrependReactor("list", "serviceaccounts", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewUnauthorized("fake: token expired")
	})

	cleaned, err := CleanupExpired(context.Background(), clientset, now, always)
	if !apierrors.IsUnauthorized(err) || cleaned != 0 {
		t.Fatalf("cleaned=%d err=%v, want 0 and the Unauthorized error", cleaned, err)
	}
	if !grantExists(t, clientset, "team-a", "expired") {
		t.Error("something was deleted although listing failed")
	}
}

func TestCleanupExpiredStopsWhenCancelled(t *testing.T) {
	clientset := fake.NewSimpleClientset(grant("team-a", "expired", now.Add(-time.Hour).Format(time.RFC3339), false)...)

	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	cleaned, err := CleanupExpired(ctx, clientset, now, always)
	if !errors.Is(err, context.Canceled) || cleaned != 0 {
		t.Fatalf("cleaned=%d err=%v, want 0 and context.Canceled", cleaned, err)
	}
	if !grantExists(t, clientset, "team-a", "expired") {
		t.Error("a cancelled pass deleted a grant")
	}
}

// Stop used to close a channel, so calling it twice panicked.
func TestStopIsIdempotentAndSafeBeforeStart(t *testing.T) {
	j := New(nil, time.Hour, never)
	j.Stop()
	j.Stop()

	// A stopped janitor never touches the cluster, even if started afterwards.
	j.Start()
	j.Start()
	time.Sleep(20 * time.Millisecond)
}
