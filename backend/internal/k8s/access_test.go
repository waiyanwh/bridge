package k8s

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authv1 "k8s.io/api/authentication/v1"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"
)

const testNamespace = "team-a"

func bridgeLabels() map[string]string {
	return map[string]string{LabelManagedBy: ManagedByBridge, LabelAccessUser: "dev"}
}

func testGrant(permanent bool) AccessGrant {
	return AccessGrant{
		BaseName:    "dev",
		Namespace:   testNamespace,
		Labels:      bridgeLabels(),
		Annotations: map[string]string{AnnotationExpiresAt: "2030-01-01T00:00:00Z"},
		Resources:   []string{"pods"},
		Verbs:       []string{"get", "list"},
		Permanent:   permanent,
	}
}

// objectCounts returns how many ServiceAccounts, Roles, RoleBindings and
// Secrets exist in the test namespace.
func objectCounts(t *testing.T, clientset *fake.Clientset) [4]int {
	t.Helper()
	ctx := context.Background()
	sas, err := clientset.CoreV1().ServiceAccounts(testNamespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	roles, err := clientset.RbacV1().Roles(testNamespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	bindings, err := clientset.RbacV1().RoleBindings(testNamespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	secrets, err := clientset.CoreV1().Secrets(testNamespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	return [4]int{len(sas.Items), len(roles.Items), len(bindings.Items), len(secrets.Items)}
}

func TestCreateAccessGrant(t *testing.T) {
	for _, permanent := range []bool{false, true} {
		clientset := fake.NewSimpleClientset()
		ctx := context.Background()

		rollback, err := CreateAccessGrant(ctx, clientset, testGrant(permanent))
		if err != nil {
			t.Fatalf("permanent=%v: CreateAccessGrant: %v", permanent, err)
		}

		sa, err := clientset.CoreV1().ServiceAccounts(testNamespace).Get(ctx, "dev-sa", metav1.GetOptions{})
		if err != nil {
			t.Fatalf("ServiceAccount: %v", err)
		}
		if !IsBridgeManaged(sa.Labels) || sa.Annotations[AnnotationExpiresAt] != "2030-01-01T00:00:00Z" {
			t.Fatalf("ServiceAccount metadata: labels=%v annotations=%v", sa.Labels, sa.Annotations)
		}

		role, err := clientset.RbacV1().Roles(testNamespace).Get(ctx, "dev-role", metav1.GetOptions{})
		if err != nil {
			t.Fatalf("Role: %v", err)
		}
		if len(role.Rules) != 1 || strings.Join(role.Rules[0].Resources, ",") != "pods" || strings.Join(role.Rules[0].Verbs, ",") != "get,list" {
			t.Fatalf("Role rules: %+v", role.Rules)
		}
		if !IsBridgeManaged(role.Labels) {
			t.Fatal("Role is not labelled as Bridge-managed")
		}

		binding, err := clientset.RbacV1().RoleBindings(testNamespace).Get(ctx, "dev-binding", metav1.GetOptions{})
		if err != nil {
			t.Fatalf("RoleBinding: %v", err)
		}
		if binding.RoleRef.Name != "dev-role" || len(binding.Subjects) != 1 || binding.Subjects[0].Name != "dev-sa" || binding.Subjects[0].Namespace != testNamespace {
			t.Fatalf("RoleBinding: %+v", binding)
		}

		secret, err := clientset.CoreV1().Secrets(testNamespace).Get(ctx, "dev-token", metav1.GetOptions{})
		if permanent {
			if err != nil {
				t.Fatalf("Secret: %v", err)
			}
			if secret.Type != corev1.SecretTypeServiceAccountToken || secret.Annotations["kubernetes.io/service-account.name"] != "dev-sa" || !IsBridgeManaged(secret.Labels) {
				t.Fatalf("Secret: type=%s annotations=%v labels=%v", secret.Type, secret.Annotations, secret.Labels)
			}
		} else if !apierrors.IsNotFound(err) {
			t.Fatalf("temporary grant must not create a token Secret, got err=%v", err)
		}

		// Rolling back a successful creation removes everything it created.
		rollback()
		if got := objectCounts(t, clientset); got != [4]int{} {
			t.Fatalf("permanent=%v: objects left after rollback: %v", permanent, got)
		}
	}
}

// An object that already exists is never adopted: binding a new
// ServiceAccount to somebody else's Role would grant permissions nobody
// asked for, and the later revocation would delete that Role.
func TestCreateAccessGrantNeverAdoptsExistingObjects(t *testing.T) {
	foreignRole := &rbacv1.Role{
		ObjectMeta: metav1.ObjectMeta{Name: "dev-role", Namespace: testNamespace},
		Rules:      []rbacv1.PolicyRule{{APIGroups: []string{"*"}, Resources: []string{"*"}, Verbs: []string{"*"}}},
	}

	tests := []struct {
		name      string
		existing  runtime.Object
		permanent bool
		wantKind  string
	}{
		{name: "service account", existing: &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace, Labels: bridgeLabels()}}, wantKind: "ServiceAccount"},
		{name: "role", existing: foreignRole, wantKind: "Role"},
		{name: "role binding", existing: &rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "dev-binding", Namespace: testNamespace}}, wantKind: "RoleBinding"},
		{name: "token secret", existing: &corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "dev-token", Namespace: testNamespace}}, permanent: true, wantKind: "Secret"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			clientset := fake.NewSimpleClientset(tt.existing)
			before := objectCounts(t, clientset)

			_, err := CreateAccessGrant(context.Background(), clientset, testGrant(tt.permanent))
			if err == nil {
				t.Fatal("CreateAccessGrant succeeded although an object with the same name exists")
			}
			if !apierrors.IsAlreadyExists(err) {
				t.Fatalf("error should be AlreadyExists, got: %v", err)
			}
			var createErr *AccessCreateError
			if !errors.As(err, &createErr) || createErr.Kind != tt.wantKind {
				t.Fatalf("error = %#v, want an AccessCreateError for %s", err, tt.wantKind)
			}

			// Only the pre-existing object is left, and it is unchanged.
			if after := objectCounts(t, clientset); after != before {
				t.Fatalf("objects (sa, role, binding, secret) before=%v after=%v: the failed creation left something behind", before, after)
			}
			if tt.wantKind == "Role" {
				role, err := clientset.RbacV1().Roles(testNamespace).Get(context.Background(), "dev-role", metav1.GetOptions{})
				if err != nil {
					t.Fatalf("the pre-existing Role was removed: %v", err)
				}
				if len(role.Labels) != 0 || role.Rules[0].Verbs[0] != "*" {
					t.Fatalf("the pre-existing Role was modified: %+v", role)
				}
			}
		})
	}
}

func TestCreateAccessGrantRollsBackOnAPIError(t *testing.T) {
	clientset := fake.NewSimpleClientset()
	forbidden := apierrors.NewForbidden(schema.GroupResource{Group: "rbac.authorization.k8s.io", Resource: "rolebindings"}, "dev-binding", errors.New("fake: not allowed"))
	clientset.PrependReactor("create", "rolebindings", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, forbidden
	})

	_, err := CreateAccessGrant(context.Background(), clientset, testGrant(false))
	if !apierrors.IsForbidden(err) {
		t.Fatalf("error = %v, want Forbidden", err)
	}
	if got := objectCounts(t, clientset); got != [4]int{} {
		t.Fatalf("objects left behind after a failed creation: %v", got)
	}
}

func TestRevokeAccessGrant(t *testing.T) {
	ctx := context.Background()

	managed := func() []runtime.Object {
		return []runtime.Object{
			&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace, Labels: bridgeLabels()}},
			&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "dev-role", Namespace: testNamespace, Labels: bridgeLabels()}},
			&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "dev-binding", Namespace: testNamespace, Labels: bridgeLabels()}},
			&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "dev-token", Namespace: testNamespace, Labels: bridgeLabels()}},
		}
	}

	t.Run("removes every managed object of the grant and nothing else", func(t *testing.T) {
		objects := append(managed(),
			&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "other-sa", Namespace: testNamespace, Labels: bridgeLabels()}},
			&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "other-role", Namespace: testNamespace, Labels: bridgeLabels()}},
			&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "dev-role", Namespace: "another-namespace", Labels: bridgeLabels()}},
		)
		clientset := fake.NewSimpleClientset(objects...)

		if _, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 {
			t.Fatalf("RevokeAccessGrant: %v", errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{1, 1, 0, 0} {
			t.Fatalf("objects (sa, role, binding, secret) after revoke = %v, want only the other grant", got)
		}
		if _, err := clientset.RbacV1().Roles("another-namespace").Get(ctx, "dev-role", metav1.GetOptions{}); err != nil {
			t.Fatalf("a same-named Role in another namespace was removed: %v", err)
		}
	})

	t.Run("temporary grant without secret", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(managed()[:3]...)
		if _, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 {
			t.Fatalf("RevokeAccessGrant: %v", errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{} {
			t.Fatalf("objects left: %v", got)
		}
	})

	t.Run("already gone is not an error", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		if removed, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 || removed != 0 {
			t.Fatalf("RevokeAccessGrant = %d, %v; want nothing removed and no error", removed, errs)
		}
	})

	// The ServiceAccount is what the grant is found by, so it goes last.
	t.Run("deletion order", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(managed()...)
		if removed, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 || removed != 4 {
			t.Fatalf("RevokeAccessGrant = %d, %v; want 4 objects removed", removed, errs)
		}
		var order []string
		for _, action := range clientset.Actions() {
			if action.GetVerb() == "delete" {
				order = append(order, action.GetResource().Resource)
			}
		}
		if got := strings.Join(order, " "); got != "rolebindings roles secrets serviceaccounts" {
			t.Fatalf("deleted in the order %q", got)
		}
	})

	// Before the fix a revocation that deleted the ServiceAccount but failed
	// on another object left that object behind for good.
	t.Run("leftovers without a service account are removed", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(managed()[1:]...)
		if removed, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 || removed != 3 {
			t.Fatalf("RevokeAccessGrant = %d, %v; want 3 objects removed", removed, errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{} {
			t.Fatalf("objects left: %v", got)
		}
	})

	// Before the fix, objects were deleted by derived name alone, so a
	// Role, RoleBinding or Secret that only happened to share the name was
	// deleted together with the grant.
	t.Run("objects that are not managed by Bridge are left alone", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(
			&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace, Labels: bridgeLabels()}},
			&rbacv1.Role{ObjectMeta: metav1.ObjectMeta{Name: "dev-role", Namespace: testNamespace}},
			&rbacv1.RoleBinding{ObjectMeta: metav1.ObjectMeta{Name: "dev-binding", Namespace: testNamespace, Labels: map[string]string{LabelManagedBy: "helm"}}},
			&corev1.Secret{ObjectMeta: metav1.ObjectMeta{Name: "dev-token", Namespace: testNamespace}},
		)

		if _, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 {
			t.Fatalf("RevokeAccessGrant: %v", errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{0, 1, 1, 1} {
			t.Fatalf("objects (sa, role, binding, secret) after revoke = %v, want only the ServiceAccount removed", got)
		}
	})

	t.Run("an unmanaged service account is left alone", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(
			&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace}},
		)
		if _, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 {
			t.Fatalf("RevokeAccessGrant: %v", errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{1, 0, 0, 0} {
			t.Fatalf("objects after revoke = %v, want the unmanaged ServiceAccount kept", got)
		}
	})

	t.Run("a failed deletion is reported and keeps the service account", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(managed()...)
		refuse := true
		clientset.PrependReactor("delete", "roles", func(k8stesting.Action) (bool, runtime.Object, error) {
			if !refuse {
				return false, nil, nil
			}
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "rbac.authorization.k8s.io", Resource: "roles"}, "dev-role", errors.New("fake: not allowed"))
		})

		removed, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev")
		if len(errs) != 1 {
			t.Fatalf("got %d errors, want 1: %v", len(errs), errs)
		}
		if !strings.HasPrefix(errs[0].Error(), "Role: ") || !apierrors.IsForbidden(errs[0]) {
			t.Fatalf("error = %v, want a Forbidden error prefixed with the kind", errs[0])
		}
		// The other deletions are still attempted. The ServiceAccount stays,
		// so the grant can still be found and revoked again.
		if got := objectCounts(t, clientset); got != [4]int{1, 1, 0, 0} || removed != 2 {
			t.Fatalf("objects (sa, role, binding, secret) after revoke = %v (%d removed), want the ServiceAccount and the Role left", got, removed)
		}

		refuse = false
		if removed, errs := RevokeAccessGrant(ctx, clientset, testNamespace, "dev"); len(errs) != 0 || removed != 2 {
			t.Fatalf("retry = %d, %v; want the remaining 2 objects removed", removed, errs)
		}
		if got := objectCounts(t, clientset); got != [4]int{} {
			t.Fatalf("objects left after the retry: %v", got)
		}
	})
}

func TestAccessNames(t *testing.T) {
	names := AccessNamesFor("dev")
	if names.ServiceAccount != "dev-sa" || names.Role != "dev-role" || names.RoleBinding != "dev-binding" || names.Secret != "dev-token" {
		t.Fatalf("AccessNamesFor = %+v", names)
	}
	if got := AccessBaseName("dev-sa"); got != "dev" {
		t.Fatalf("AccessBaseName = %q", got)
	}
}

// grantTokenSecret is the token Secret of the "dev" grant as the cluster's
// token controller leaves it. The values are placeholders, not credentials.
func grantTokenSecret(mutate func(*corev1.Secret)) *corev1.Secret {
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:        "dev-token",
			Namespace:   testNamespace,
			Labels:      bridgeLabels(),
			Annotations: map[string]string{corev1.ServiceAccountNameKey: "dev-sa"},
		},
		Type: corev1.SecretTypeServiceAccountToken,
		Data: map[string][]byte{
			corev1.ServiceAccountTokenKey:  []byte("fake-sa-token"),
			corev1.ServiceAccountRootCAKey: []byte("fake-ca-pem"),
		},
	}
	if mutate != nil {
		mutate(secret)
	}
	return secret
}

func TestStoredAccessToken(t *testing.T) {
	tests := []struct {
		name      string
		objects   []runtime.Object
		wantToken string
		wantCA    string
	}{
		{name: "no secret", objects: nil},
		{name: "populated token secret", objects: []runtime.Object{grantTokenSecret(nil)}, wantToken: "fake-sa-token", wantCA: "fake-ca-pem"},
		{name: "not populated yet", objects: []runtime.Object{grantTokenSecret(func(s *corev1.Secret) { s.Data = nil })}},

		// The name is derived, so it can collide with a Secret that has
		// nothing to do with the grant. Its "token" must never be used.
		{name: "same name but not managed by Bridge", objects: []runtime.Object{grantTokenSecret(func(s *corev1.Secret) { s.Labels = nil })}},
		{name: "same name but an application secret", objects: []runtime.Object{grantTokenSecret(func(s *corev1.Secret) { s.Type = corev1.SecretTypeOpaque })}},
		{name: "token of another service account", objects: []runtime.Object{grantTokenSecret(func(s *corev1.Secret) {
			s.Annotations[corev1.ServiceAccountNameKey] = "admin-sa"
		})}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			clientset := fake.NewSimpleClientset(tt.objects...)
			token, ca, err := StoredAccessToken(context.Background(), clientset, testNamespace, "dev")
			if err != nil {
				t.Fatalf("StoredAccessToken: %v", err)
			}
			if token != tt.wantToken || string(ca) != tt.wantCA {
				t.Fatalf("token=%q ca=%q, want token=%q ca=%q", token, ca, tt.wantToken, tt.wantCA)
			}
		})
	}

	t.Run("an API error is returned", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		clientset.PrependReactor("get", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, "dev-token", errors.New("fake: not allowed"))
		})
		if _, _, err := StoredAccessToken(context.Background(), clientset, testNamespace, "dev"); !apierrors.IsForbidden(err) {
			t.Fatalf("error = %v, want Forbidden", err)
		}
	})
}

func TestWaitForStoredAccessToken(t *testing.T) {
	const interval = 5 * time.Millisecond

	t.Run("returns once the cluster has populated the secret", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		gets := 0
		clientset.PrependReactor("get", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
			gets++
			if gets < 3 {
				return true, grantTokenSecret(func(s *corev1.Secret) { s.Data = nil }), nil
			}
			return true, grantTokenSecret(nil), nil
		})

		token, ca, err := waitForStoredAccessToken(context.Background(), clientset, testNamespace, "dev", interval, 5*time.Second)
		if err != nil {
			t.Fatalf("waitForStoredAccessToken: %v", err)
		}
		if token != "fake-sa-token" || string(ca) != "fake-ca-pem" || gets != 3 {
			t.Fatalf("token=%q ca=%q after %d reads", token, ca, gets)
		}
	})

	t.Run("gives up after the timeout", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(grantTokenSecret(func(s *corev1.Secret) { s.Data = nil }))
		_, _, err := waitForStoredAccessToken(context.Background(), clientset, testNamespace, "dev", interval, 30*time.Millisecond)
		if !errors.Is(err, ErrAccessTokenNotReady) {
			t.Fatalf("error = %v, want ErrAccessTokenNotReady", err)
		}
	})

	// The old loop slept through a cancelled request for up to five seconds.
	t.Run("stops when the request is cancelled", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		started := time.Now()
		_, _, err := waitForStoredAccessToken(ctx, clientset, testNamespace, "dev", time.Hour, time.Hour)
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("error = %v, want context.Canceled", err)
		}
		if elapsed := time.Since(started); elapsed > 2*time.Second {
			t.Fatalf("returned after %s", elapsed)
		}
	})

	t.Run("an API error ends the wait", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		clientset.PrependReactor("get", "secrets", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "secrets"}, "dev-token", errors.New("fake: not allowed"))
		})
		_, _, err := waitForStoredAccessToken(context.Background(), clientset, testNamespace, "dev", time.Hour, time.Hour)
		if !apierrors.IsForbidden(err) {
			t.Fatalf("error = %v, want Forbidden", err)
		}
	})
}

func TestRequestAccessToken(t *testing.T) {
	t.Run("asks for a token of the grant's service account with the lifetime", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		var gotName string
		var gotSeconds int64
		// The cluster caps the lifetime at one hour.
		capped := time.Date(2030, 1, 1, 1, 0, 0, 0, time.UTC)
		clientset.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
			create, ok := action.(k8stesting.CreateActionImpl)
			if !ok || action.GetSubresource() != "token" {
				return false, nil, nil
			}
			request := create.GetObject().(*authv1.TokenRequest)
			gotName = create.Name
			gotSeconds = *request.Spec.ExpirationSeconds
			return true, &authv1.TokenRequest{Status: authv1.TokenRequestStatus{Token: "fake-short-lived-token", ExpirationTimestamp: metav1.NewTime(capped)}}, nil
		})

		token, expiresAt, err := RequestAccessToken(context.Background(), clientset, testNamespace, "dev", 90*time.Minute)
		if err != nil {
			t.Fatalf("RequestAccessToken: %v", err)
		}
		if token != "fake-short-lived-token" || gotName != "dev-sa" || gotSeconds != 5400 {
			t.Fatalf("token=%q serviceAccount=%q seconds=%d", token, gotName, gotSeconds)
		}
		if !expiresAt.Equal(capped) {
			t.Fatalf("expiresAt = %s, want the cluster's %s", expiresAt, capped)
		}
	})

	t.Run("an empty token is an error", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		clientset.PrependReactor("create", "serviceaccounts", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, &authv1.TokenRequest{}, nil
		})
		if _, _, err := RequestAccessToken(context.Background(), clientset, testNamespace, "dev", time.Hour); err == nil {
			t.Fatal("an empty token was accepted")
		}
	})

	t.Run("an API error is returned as is", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		clientset.PrependReactor("create", "serviceaccounts", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewInvalid(schema.GroupKind{Group: "authentication.k8s.io", Kind: "TokenRequest"}, "dev-sa", nil)
		})
		if _, _, err := RequestAccessToken(context.Background(), clientset, testNamespace, "dev", time.Minute); !apierrors.IsInvalid(err) {
			t.Fatalf("error = %v, want Invalid", err)
		}
	})
}

func TestAlignAccessExpiry(t *testing.T) {
	ctx := context.Background()
	recorded := time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC) // as in testGrant

	expiries := func(t *testing.T, clientset *fake.Clientset) [3]string {
		t.Helper()
		sa, err := clientset.CoreV1().ServiceAccounts(testNamespace).Get(ctx, "dev-sa", metav1.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		role, err := clientset.RbacV1().Roles(testNamespace).Get(ctx, "dev-role", metav1.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		binding, err := clientset.RbacV1().RoleBindings(testNamespace).Get(ctx, "dev-binding", metav1.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		return [3]string{sa.Annotations[AnnotationExpiresAt], role.Annotations[AnnotationExpiresAt], binding.Annotations[AnnotationExpiresAt]}
	}

	for _, tt := range []struct {
		name   string
		actual time.Time
		want   string
	}{
		{name: "shorter than requested", actual: recorded.Add(-7 * time.Hour), want: "2029-12-31T17:00:00Z"},
		{name: "longer than requested", actual: recorded.Add(time.Hour), want: "2030-01-01T01:00:00Z"},
		{name: "a few seconds apart", actual: recorded.Add(2 * time.Second), want: "2030-01-01T00:00:00Z"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			clientset := fake.NewSimpleClientset()
			if _, err := CreateAccessGrant(ctx, clientset, testGrant(false)); err != nil {
				t.Fatal(err)
			}
			if err := AlignAccessExpiry(ctx, clientset, testNamespace, "dev", recorded, tt.actual); err != nil {
				t.Fatalf("AlignAccessExpiry: %v", err)
			}
			if got := expiries(t, clientset); got != [3]string{tt.want, tt.want, tt.want} {
				t.Fatalf("expiry on (sa, role, binding) = %v, want %s", got, tt.want)
			}
			sa, _ := clientset.CoreV1().ServiceAccounts(testNamespace).Get(ctx, "dev-sa", metav1.GetOptions{})
			if !IsBridgeManaged(sa.Labels) {
				t.Fatal("the patch dropped the labels")
			}
		})
	}
}

func TestClusterCAData(t *testing.T) {
	caFile := filepath.Join(t.TempDir(), "ca.crt")
	if err := os.WriteFile(caFile, []byte("fake-ca-from-file"), 0o600); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name    string
		config  *rest.Config
		want    string
		wantErr bool
	}{
		{name: "nil config", config: nil},
		{name: "neither", config: &rest.Config{}},
		{name: "inline data", config: &rest.Config{TLSClientConfig: rest.TLSClientConfig{CAData: []byte("fake-inline-ca")}}, want: "fake-inline-ca"},
		// Before the fix only inline data was used, so a kubeconfig that
		// references a CA file produced a kubeconfig without any CA.
		{name: "file", config: &rest.Config{TLSClientConfig: rest.TLSClientConfig{CAFile: caFile}}, want: "fake-ca-from-file"},
		{name: "inline data wins over the file", config: &rest.Config{TLSClientConfig: rest.TLSClientConfig{CAData: []byte("fake-inline-ca"), CAFile: caFile}}, want: "fake-inline-ca"},
		{name: "unreadable file", config: &rest.Config{TLSClientConfig: rest.TLSClientConfig{CAFile: filepath.Join(t.TempDir(), "missing.crt")}}, wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ClusterCAData(tt.config)
			if (err != nil) != tt.wantErr {
				t.Fatalf("error = %v, wantErr %v", err, tt.wantErr)
			}
			if string(got) != tt.want {
				t.Fatalf("CA = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestGetAccessServiceAccount(t *testing.T) {
	ctx := context.Background()

	t.Run("managed", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace, Labels: bridgeLabels()}})
		sa, err := GetAccessServiceAccount(ctx, clientset, testNamespace, "dev")
		if err != nil || sa.Name != "dev-sa" {
			t.Fatalf("sa=%v err=%v", sa, err)
		}
	})

	t.Run("missing is the API's NotFound", func(t *testing.T) {
		_, err := GetAccessServiceAccount(ctx, fake.NewSimpleClientset(), testNamespace, "dev")
		if !apierrors.IsNotFound(err) {
			t.Fatalf("error = %v, want NotFound", err)
		}
	})

	t.Run("a service account Bridge did not create is refused", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: testNamespace}})
		_, err := GetAccessServiceAccount(ctx, clientset, testNamespace, "dev")
		if !errors.Is(err, ErrAccessNotManaged) {
			t.Fatalf("error = %v, want ErrAccessNotManaged", err)
		}
	})

	// Before the fix every failure was reported as "not found".
	t.Run("other API errors keep their meaning", func(t *testing.T) {
		clientset := fake.NewSimpleClientset()
		clientset.PrependReactor("get", "serviceaccounts", func(k8stesting.Action) (bool, runtime.Object, error) {
			return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "serviceaccounts"}, "dev-sa", errors.New("fake: not allowed"))
		})
		_, err := GetAccessServiceAccount(ctx, clientset, testNamespace, "dev")
		if !apierrors.IsForbidden(err) {
			t.Fatalf("error = %v, want Forbidden", err)
		}
	})
}
