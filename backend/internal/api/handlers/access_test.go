package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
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

func testContext() (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/", nil)
	return c, recorder
}

// issueTokensUntil makes the fake cluster issue tokens that expire at expiry,
// whatever lifetime was requested.
func issueTokensUntil(clientset *fake.Clientset, expiry time.Time) {
	clientset.PrependReactor("create", "serviceaccounts", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() != "token" {
			return false, nil, nil
		}
		return true, &authv1.TokenRequest{Status: authv1.TokenRequestStatus{
			Token: "fake-token", ExpirationTimestamp: metav1.NewTime(expiry),
		}}, nil
	})
}

var testRequest = CreateBridgeAccessRequest{
	UserLabel: "dev", Namespace: "shop", Duration: "24h",
	Permissions: Permissions{Resources: []string{"pods"}, Verbs: []string{"get"}},
}

// Before the fix the response and the annotation claimed the requested 24
// hours although the cluster had capped the token at one.
func TestIssueAccessReportsTheRealExpiry(t *testing.T) {
	expiry := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	clientset := fake.NewSimpleClientset()
	issueTokensUntil(clientset, expiry)

	c, recorder := testContext()
	issueAccess(c, clientset, &rest.Config{Host: "https://cluster.invalid"}, testRequest, 24*time.Hour)

	var response CreateBridgeAccessResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("got %d %s", recorder.Code, recorder.Body)
	}
	want := expiry.Format(time.RFC3339)
	if response.ExpiresAt != want {
		t.Errorf("expiresAt = %s, want %s", response.ExpiresAt, want)
	}
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	sa, err := clientset.CoreV1().ServiceAccounts("shop").Get(context.Background(), "dev-sa", metav1.GetOptions{})
	if err != nil || sa.Annotations[AnnotationExpiresAt] != want {
		t.Errorf("annotation = %v (%v), want %s", sa.Annotations, err, want)
	}
}

func TestIssueAccessRollsBackWhenTheExpiryCannotBeRecorded(t *testing.T) {
	clientset := fake.NewSimpleClientset()
	issueTokensUntil(clientset, time.Now().Add(time.Hour))
	clientset.PrependReactor("patch", "serviceaccounts", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "serviceaccounts"}, "dev-sa", errors.New("fake: not allowed"))
	})

	c, recorder := testContext()
	issueAccess(c, clientset, &rest.Config{Host: "https://cluster.invalid"}, testRequest, 24*time.Hour)
	if recorder.Code != http.StatusForbidden || strings.Contains(recorder.Body.String(), "fake-token") {
		t.Fatalf("got %d %s, want 403 without a token", recorder.Code, recorder.Body)
	}
	if list, err := clientset.CoreV1().ServiceAccounts("shop").List(context.Background(), metav1.ListOptions{}); err != nil || len(list.Items) != 0 {
		t.Fatalf("the ServiceAccount was left behind: %v %v", list, err)
	}
}

func TestRegenerateKubeconfigReportsTheTokensExpiry(t *testing.T) {
	expiry := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	clientset := fake.NewSimpleClientset(&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{
		Name: "dev-sa", Namespace: "shop", Labels: getBridgeLabels("dev"),
		Annotations: map[string]string{AnnotationExpiresAt: time.Now().Add(24 * time.Hour).Format(time.RFC3339)},
	}})
	issueTokensUntil(clientset, expiry)

	c, recorder := testContext()
	regenerateKubeconfig(c, clientset, &rest.Config{Host: "https://cluster.invalid"}, "shop", "dev")

	var response GetKubeconfigResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("got %d %s", recorder.Code, recorder.Body)
	}
	if want := expiry.Format(time.RFC3339); response.ExpiresAt != want {
		t.Fatalf("expiresAt = %s, want %s", response.ExpiresAt, want)
	}
}

// Without its token Secret a permanent grant gets a token that ends after an
// hour, and the answer has to say so.
func TestRegenerateKubeconfigOfAPermanentGrantWithoutItsSecret(t *testing.T) {
	expiry := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	clientset := fake.NewSimpleClientset(&corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{
		Name: "dev-sa", Namespace: "shop", Labels: getBridgeLabels("dev"),
	}})
	issueTokensUntil(clientset, expiry)

	c, recorder := testContext()
	regenerateKubeconfig(c, clientset, &rest.Config{Host: "https://cluster.invalid"}, "shop", "dev")

	var response GetKubeconfigResponse
	if err := json.Unmarshal(recorder.Body.Bytes(), &response); err != nil || recorder.Code != http.StatusOK {
		t.Fatalf("got %d %s", recorder.Code, recorder.Body)
	}
	if want := expiry.Format(time.RFC3339); response.ExpiresAt != want {
		t.Fatalf("expiresAt = %q, want %s", response.ExpiresAt, want)
	}
}

func TestRevokeAccess(t *testing.T) {
	labels := getBridgeLabels("dev")
	leftovers := func(labels map[string]string) []runtime.Object {
		meta := func(name string) metav1.ObjectMeta {
			return metav1.ObjectMeta{Name: name, Namespace: "shop", Labels: labels}
		}
		return []runtime.Object{&rbacv1.Role{ObjectMeta: meta("dev-role")}, &rbacv1.RoleBinding{ObjectMeta: meta("dev-binding")}}
	}
	foreignAccount := &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: "shop"}}

	for _, tt := range []struct {
		name       string
		objects    []runtime.Object
		wantStatus int
		wantLeft   int // Roles and RoleBindings
	}{
		{name: "nothing with this name", wantStatus: http.StatusNotFound},
		// Before the fix this was a 404 and the leftovers stayed for good.
		{name: "leftovers of an incomplete revocation", objects: leftovers(labels), wantStatus: http.StatusOK},
		{name: "objects of someone else", objects: leftovers(nil), wantStatus: http.StatusNotFound, wantLeft: 2},
		{name: "service account of someone else", objects: append(leftovers(labels), foreignAccount), wantStatus: http.StatusForbidden, wantLeft: 2},
	} {
		t.Run(tt.name, func(t *testing.T) {
			clientset := fake.NewSimpleClientset(tt.objects...)
			c, recorder := testContext()
			revokeAccess(c, clientset, "shop", "dev")
			if recorder.Code != tt.wantStatus {
				t.Fatalf("got %d %s, want %d", recorder.Code, recorder.Body, tt.wantStatus)
			}
			roles, _ := clientset.RbacV1().Roles("shop").List(context.Background(), metav1.ListOptions{})
			bindings, _ := clientset.RbacV1().RoleBindings("shop").List(context.Background(), metav1.ListOptions{})
			if left := len(roles.Items) + len(bindings.Items); left != tt.wantLeft {
				t.Fatalf("%d objects left, want %d", left, tt.wantLeft)
			}
		})
	}

	t.Run("a partial failure can be retried", func(t *testing.T) {
		objects := append(leftovers(labels), &corev1.ServiceAccount{ObjectMeta: metav1.ObjectMeta{Name: "dev-sa", Namespace: "shop", Labels: labels}})
		clientset := fake.NewSimpleClientset(objects...)
		refuse := true
		clientset.PrependReactor("delete", "rolebindings", func(k8stesting.Action) (bool, runtime.Object, error) {
			if !refuse {
				return false, nil, nil
			}
			return true, nil, apierrors.NewInternalError(errors.New("fake: unavailable"))
		})

		c, recorder := testContext()
		revokeAccess(c, clientset, "shop", "dev")
		if recorder.Code != http.StatusInternalServerError || !strings.Contains(recorder.Body.String(), "PARTIAL_DELETE") {
			t.Fatalf("got %d %s, want 500 PARTIAL_DELETE", recorder.Code, recorder.Body)
		}
		if _, err := k8s.GetAccessServiceAccount(context.Background(), clientset, "shop", "dev"); err != nil {
			t.Fatalf("the grant is no longer listed: %v", err)
		}

		refuse = false
		c, recorder = testContext()
		revokeAccess(c, clientset, "shop", "dev")
		if recorder.Code != http.StatusOK {
			t.Fatalf("retry: got %d %s", recorder.Code, recorder.Body)
		}
	})
}
