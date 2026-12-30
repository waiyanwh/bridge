package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"strings"
	"time"

	authv1 "k8s.io/api/authentication/v1"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// Metadata that marks the objects of a Bridge access grant. The handlers that
// create and revoke grants and the janitor that expires them must agree on
// these, so they are defined once.
const (
	LabelManagedBy      = "app.kubernetes.io/managed-by"
	ManagedByBridge     = "bridge"
	LabelAccessUser     = "bridge.io/access-user"
	LabelCreatedAt      = "bridge.io/created-at"
	AnnotationExpiresAt = "bridge.io/expires-at"
)

// accessCleanupTimeout bounds the removal of objects after a failed creation.
const accessCleanupTimeout = 15 * time.Second

// MinAccessTokenLifetime is the shortest lifetime the Kubernetes TokenRequest
// API issues a token for.
const MinAccessTokenLifetime = 10 * time.Minute

// How long, and how often, to look for the token of a new permanent grant.
const (
	accessTokenPollInterval = 250 * time.Millisecond
	accessTokenPollTimeout  = 5 * time.Second
)

// ErrAccessTokenNotReady is returned when the cluster did not put a token
// into the Secret of a new permanent grant in time.
var ErrAccessTokenNotReady = errors.New("the cluster did not generate a token for the ServiceAccount in time")

// ErrAccessNotManaged is returned for a ServiceAccount that has the name of a
// grant but was not created by Bridge.
var ErrAccessNotManaged = errors.New("the ServiceAccount is not managed by Bridge")

// AccessNames are the object names of one access grant. They are all derived
// from the grant's base name.
type AccessNames struct {
	ServiceAccount string
	Role           string
	RoleBinding    string
	Secret         string
}

// AccessNamesFor returns the object names for a grant's base name.
func AccessNamesFor(baseName string) AccessNames {
	return AccessNames{
		ServiceAccount: baseName + "-sa",
		Role:           baseName + "-role",
		RoleBinding:    baseName + "-binding",
		Secret:         baseName + "-token",
	}
}

// AccessBaseName returns the grant base name for a ServiceAccount name.
func AccessBaseName(serviceAccountName string) string {
	return strings.TrimSuffix(serviceAccountName, "-sa")
}

// IsBridgeManaged reports whether an object's labels mark it as created by Bridge.
func IsBridgeManaged(labels map[string]string) bool {
	return labels[LabelManagedBy] == ManagedByBridge
}

// AccessGrant describes the objects to create for a new access grant.
type AccessGrant struct {
	BaseName    string
	Namespace   string
	Labels      map[string]string
	Annotations map[string]string
	Resources   []string
	Verbs       []string
	// Permanent grants get a long-lived token Secret; temporary grants use
	// the TokenRequest API and have no Secret.
	Permanent bool
}

// AccessCreateError reports which object of a grant could not be created.
type AccessCreateError struct {
	// Kind is "ServiceAccount", "Role", "RoleBinding" or "Secret".
	Kind string
	Name string
	Err  error
}

func (e *AccessCreateError) Error() string {
	return fmt.Sprintf("Failed to create %s: %v", e.Kind, e.Err)
}

func (e *AccessCreateError) Unwrap() error {
	return e.Err
}

// CreateAccessGrant creates the ServiceAccount, Role and RoleBinding of a
// grant, plus the token Secret for a permanent one.
//
// It never adopts an object that already exists. Reusing an existing Role
// would bind the new ServiceAccount to rules nobody reviewed for this grant,
// and reusing an existing ServiceAccount would keep its old expiry. Instead
// the AlreadyExists error is returned (wrapped in *AccessCreateError) and
// everything this call created is removed again.
//
// On success the returned rollback function removes exactly the objects this
// call created; use it when a later step of issuing the grant fails.
func CreateAccessGrant(ctx context.Context, clientset kubernetes.Interface, grant AccessGrant) (rollback func(), err error) {
	names := AccessNamesFor(grant.BaseName)
	ns := grant.Namespace

	// undo holds one deletion per created object, in creation order.
	var undo []func(context.Context) error
	rollback = func() {
		// The request may already be cancelled; clean up regardless.
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), accessCleanupTimeout)
		defer cancel()
		for i := len(undo) - 1; i >= 0; i-- {
			if err := undo[i](cleanupCtx); err != nil && !apierrors.IsNotFound(err) {
				log.Printf("[Access] Rollback of %s/%s failed: %v", ns, grant.BaseName, err)
			}
		}
		undo = nil
	}
	fail := func(kind, name string, err error) (func(), error) {
		rollback()
		return func() {}, &AccessCreateError{Kind: kind, Name: name, Err: err}
	}

	sa, err := clientset.CoreV1().ServiceAccounts(ns).Create(ctx, &corev1.ServiceAccount{
		ObjectMeta: metav1.ObjectMeta{
			Name:        names.ServiceAccount,
			Namespace:   ns,
			Labels:      grant.Labels,
			Annotations: grant.Annotations,
		},
	}, metav1.CreateOptions{})
	if err != nil {
		return fail("ServiceAccount", names.ServiceAccount, err)
	}
	undo = append(undo, func(ctx context.Context) error {
		return clientset.CoreV1().ServiceAccounts(ns).Delete(ctx, names.ServiceAccount, deleteExactly(sa.UID))
	})

	role, err := clientset.RbacV1().Roles(ns).Create(ctx, &rbacv1.Role{
		ObjectMeta: metav1.ObjectMeta{
			Name:        names.Role,
			Namespace:   ns,
			Labels:      grant.Labels,
			Annotations: grant.Annotations,
		},
		Rules: []rbacv1.PolicyRule{
			{
				APIGroups: []string{"", "apps", "batch", "extensions"},
				Resources: grant.Resources,
				Verbs:     grant.Verbs,
			},
		},
	}, metav1.CreateOptions{})
	if err != nil {
		return fail("Role", names.Role, err)
	}
	undo = append(undo, func(ctx context.Context) error {
		return clientset.RbacV1().Roles(ns).Delete(ctx, names.Role, deleteExactly(role.UID))
	})

	binding, err := clientset.RbacV1().RoleBindings(ns).Create(ctx, &rbacv1.RoleBinding{
		ObjectMeta: metav1.ObjectMeta{
			Name:        names.RoleBinding,
			Namespace:   ns,
			Labels:      grant.Labels,
			Annotations: grant.Annotations,
		},
		Subjects: []rbacv1.Subject{
			{
				Kind:      "ServiceAccount",
				Name:      names.ServiceAccount,
				Namespace: ns,
			},
		},
		RoleRef: rbacv1.RoleRef{
			APIGroup: "rbac.authorization.k8s.io",
			Kind:     "Role",
			Name:     names.Role,
		},
	}, metav1.CreateOptions{})
	if err != nil {
		return fail("RoleBinding", names.RoleBinding, err)
	}
	undo = append(undo, func(ctx context.Context) error {
		return clientset.RbacV1().RoleBindings(ns).Delete(ctx, names.RoleBinding, deleteExactly(binding.UID))
	})

	if grant.Permanent {
		secret, err := clientset.CoreV1().Secrets(ns).Create(ctx, &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:      names.Secret,
				Namespace: ns,
				Annotations: map[string]string{
					"kubernetes.io/service-account.name": names.ServiceAccount,
				},
				Labels: grant.Labels,
			},
			Type: corev1.SecretTypeServiceAccountToken,
		}, metav1.CreateOptions{})
		if err != nil {
			return fail("Secret", names.Secret, err)
		}
		undo = append(undo, func(ctx context.Context) error {
			return clientset.CoreV1().Secrets(ns).Delete(ctx, names.Secret, deleteExactly(secret.UID))
		})
	}

	return rollback, nil
}

// deleteExactly returns delete options that only match the object with this
// UID, so an object that was replaced in the meantime is left alone.
func deleteExactly(uid types.UID) metav1.DeleteOptions {
	if uid == "" {
		return metav1.DeleteOptions{}
	}
	return metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}}
}

// RevokeAccessGrant deletes the objects of one access grant: its RoleBinding,
// Role and token Secret, and last its ServiceAccount.
//
// The ServiceAccount anchors the grant: grants are listed, revoked and expired
// by it. It is therefore deleted only when everything else is gone. If
// something could not be deleted, the grant stays listed, and revoking it
// again (or the janitor's next pass) picks up the rest. The other deletions
// are all attempted even when one fails: each of them takes permissions or
// credentials away from the grant's user.
//
// It also works when the ServiceAccount is already gone, to remove what an
// earlier, incomplete revocation left behind.
//
// The names of these objects are only derived from the grant's base name, so
// each one is deleted only if it carries the Bridge managed-by label. A Role
// or Secret that merely has a matching name belongs to someone else and is
// left untouched. Objects that are already gone are not errors.
//
// It returns how many objects it removed and one error per object that could
// not be removed, each prefixed with the object's kind.
func RevokeAccessGrant(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string) (removed int, errs []error) {
	names := AccessNamesFor(baseName)

	remove := func(kind string, get func() (metav1.Object, error), del func(metav1.DeleteOptions) error) {
		obj, err := get()
		if apierrors.IsNotFound(err) {
			return
		}
		if err != nil {
			errs = append(errs, fmt.Errorf("%s: %w", kind, err))
			return
		}
		if !IsBridgeManaged(obj.GetLabels()) {
			log.Printf("[Access] Leaving %s %s/%s alone: it is not managed by Bridge", kind, namespace, obj.GetName())
			return
		}
		err = del(deleteExactly(obj.GetUID()))
		if err == nil {
			removed++
		} else if !apierrors.IsNotFound(err) {
			errs = append(errs, fmt.Errorf("%s: %w", kind, err))
		}
	}

	remove("RoleBinding",
		func() (metav1.Object, error) {
			return clientset.RbacV1().RoleBindings(namespace).Get(ctx, names.RoleBinding, metav1.GetOptions{})
		},
		func(opts metav1.DeleteOptions) error {
			return clientset.RbacV1().RoleBindings(namespace).Delete(ctx, names.RoleBinding, opts)
		})

	remove("Role",
		func() (metav1.Object, error) {
			return clientset.RbacV1().Roles(namespace).Get(ctx, names.Role, metav1.GetOptions{})
		},
		func(opts metav1.DeleteOptions) error {
			return clientset.RbacV1().Roles(namespace).Delete(ctx, names.Role, opts)
		})

	remove("Secret",
		func() (metav1.Object, error) {
			return clientset.CoreV1().Secrets(namespace).Get(ctx, names.Secret, metav1.GetOptions{})
		},
		func(opts metav1.DeleteOptions) error {
			return clientset.CoreV1().Secrets(namespace).Delete(ctx, names.Secret, opts)
		})

	if len(errs) > 0 {
		return removed, errs
	}

	remove("ServiceAccount",
		func() (metav1.Object, error) {
			return clientset.CoreV1().ServiceAccounts(namespace).Get(ctx, names.ServiceAccount, metav1.GetOptions{})
		},
		func(opts metav1.DeleteOptions) error {
			return clientset.CoreV1().ServiceAccounts(namespace).Delete(ctx, names.ServiceAccount, opts)
		})

	return removed, errs
}

// GetAccessServiceAccount returns the ServiceAccount that anchors the grant
// with this base name: it carries the grant's labels and expiry. The error is
// the API server's NotFound when there is none and ErrAccessNotManaged when
// the ServiceAccount exists but does not carry the Bridge managed-by label.
func GetAccessServiceAccount(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string) (*corev1.ServiceAccount, error) {
	sa, err := clientset.CoreV1().ServiceAccounts(namespace).Get(ctx, AccessNamesFor(baseName).ServiceAccount, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if !IsBridgeManaged(sa.Labels) {
		return nil, ErrAccessNotManaged
	}
	return sa, nil
}

// StoredAccessToken returns the long-lived token of a permanent grant and the
// cluster CA stored next to it. The token is empty when the grant has no
// populated token Secret.
//
// The Secret is found by a name derived from the grant's base name, so it is
// only used when it is the ServiceAccount token Secret that Bridge created for
// this grant. A Secret of another application that merely has a matching name
// must never end up in a generated kubeconfig.
func StoredAccessToken(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string) (token string, caData []byte, err error) {
	names := AccessNamesFor(baseName)
	secret, err := clientset.CoreV1().Secrets(namespace).Get(ctx, names.Secret, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	if !IsBridgeManaged(secret.Labels) ||
		secret.Type != corev1.SecretTypeServiceAccountToken ||
		secret.Annotations[corev1.ServiceAccountNameKey] != names.ServiceAccount {
		return "", nil, nil
	}
	return string(secret.Data[corev1.ServiceAccountTokenKey]), secret.Data[corev1.ServiceAccountRootCAKey], nil
}

// WaitForStoredAccessToken waits for the cluster to populate the token Secret
// of a new permanent grant. It returns ErrAccessTokenNotReady when that does
// not happen in time, and the context's error when ctx ends first.
func WaitForStoredAccessToken(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string) (token string, caData []byte, err error) {
	return waitForStoredAccessToken(ctx, clientset, namespace, baseName, accessTokenPollInterval, accessTokenPollTimeout)
}

func waitForStoredAccessToken(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string, interval, timeout time.Duration) (string, []byte, error) {
	deadline := time.NewTimer(timeout)
	defer deadline.Stop()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		token, caData, err := StoredAccessToken(ctx, clientset, namespace, baseName)
		if err != nil {
			return "", nil, err
		}
		if token != "" {
			return token, caData, nil
		}
		select {
		case <-ctx.Done():
			return "", nil, ctx.Err()
		case <-deadline.C:
			return "", nil, ErrAccessTokenNotReady
		case <-ticker.C:
		}
	}
}

// RequestAccessToken asks the cluster for a token of the grant's
// ServiceAccount that expires after lifetime, and returns it with the time it
// really expires. The cluster may issue a shorter-lived token than requested
// (an administrator can cap the lifetime); it rejects lifetimes shorter than
// MinAccessTokenLifetime.
func RequestAccessToken(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string, lifetime time.Duration) (token string, expiresAt time.Time, err error) {
	seconds := int64(lifetime / time.Second)
	requested := time.Now().Add(lifetime)
	response, err := clientset.CoreV1().ServiceAccounts(namespace).CreateToken(
		ctx,
		AccessNamesFor(baseName).ServiceAccount,
		&authv1.TokenRequest{Spec: authv1.TokenRequestSpec{ExpirationSeconds: &seconds}},
		metav1.CreateOptions{},
	)
	if err != nil {
		return "", time.Time{}, err
	}
	if response.Status.Token == "" {
		return "", time.Time{}, errors.New("the cluster returned an empty token")
	}
	expiresAt = response.Status.ExpirationTimestamp.Time
	if expiresAt.IsZero() {
		// Required by the API, so this is not expected from a real cluster.
		expiresAt = requested
	}
	return response.Status.Token, expiresAt, nil
}

// accessExpiryTolerance is how far the recorded expiry of a grant may be from
// that of its token. The two always differ by the time it takes to create the
// grant; that is not worth three more requests per grant.
const accessExpiryTolerance = 30 * time.Second

// AlignAccessExpiry makes the expiry recorded on a new grant's objects agree
// with the expiry of the token that was issued for it, so that the janitor and
// the access list do not go by a time the cluster did not agree to. recorded
// is what the objects were created with.
func AlignAccessExpiry(ctx context.Context, clientset kubernetes.Interface, namespace, baseName string, recorded, actual time.Time) error {
	if actual.Sub(recorded).Abs() <= accessExpiryTolerance {
		return nil
	}

	patch, err := json.Marshal(map[string]interface{}{
		"metadata": map[string]interface{}{
			"annotations": map[string]string{AnnotationExpiresAt: actual.Format(time.RFC3339)},
		},
	})
	if err != nil {
		return err
	}

	names := AccessNamesFor(baseName)
	if _, err := clientset.CoreV1().ServiceAccounts(namespace).Patch(ctx, names.ServiceAccount, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return fmt.Errorf("ServiceAccount: %w", err)
	}
	if _, err := clientset.RbacV1().Roles(namespace).Patch(ctx, names.Role, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return fmt.Errorf("Role: %w", err)
	}
	if _, err := clientset.RbacV1().RoleBindings(namespace).Patch(ctx, names.RoleBinding, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return fmt.Errorf("RoleBinding: %w", err)
	}
	return nil
}

// ClusterCAData returns the PEM certificate authority that config verifies
// the API server with: the inline data, or the contents of the file the
// kubeconfig points to. It returns nil when the config names neither.
//
// A generated kubeconfig has to embed the certificate; a kubeconfig that
// references a CA file (minikube does) has no inline data to copy.
func ClusterCAData(config *rest.Config) ([]byte, error) {
	if config == nil {
		return nil, nil
	}
	if len(config.CAData) > 0 {
		return config.CAData, nil
	}
	if config.CAFile == "" {
		return nil, nil
	}
	data, err := os.ReadFile(config.CAFile)
	if err != nil {
		return nil, fmt.Errorf("cannot read the cluster certificate authority: %w", err)
	}
	return data, nil
}
