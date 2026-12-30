package handlers

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"sigs.k8s.io/yaml"
)

// Bridge label constants. They are defined once, in the k8s package, because
// the grant lifecycle there and the janitor must agree on them.
const (
	LabelManagedBy      = k8s.LabelManagedBy
	LabelAccessUser     = k8s.LabelAccessUser
	LabelCreatedAt      = k8s.LabelCreatedAt
	AnnotationExpiresAt = k8s.AnnotationExpiresAt
	ManagedByBridge     = k8s.ManagedByBridge
)

// accessRevokeTimeout bounds a revocation, which is not tied to the request.
const accessRevokeTimeout = 30 * time.Second

// AccessHandler handles RBAC and access-related HTTP requests
type AccessHandler struct {
	k8sService *k8s.Service
}

// NewAccessHandler creates a new AccessHandler
func NewAccessHandler(k8sService *k8s.Service) *AccessHandler {
	return &AccessHandler{
		k8sService: k8sService,
	}
}

// Permissions defines the RBAC permissions for the generated kubeconfig
type Permissions struct {
	Resources []string `json:"resources"` // e.g., ["deployments", "pods", "secrets"]
	Verbs     []string `json:"verbs"`     // e.g., ["get", "list", "create", "update"]
}

// CreateBridgeAccessRequest represents a request to create bridge access
type CreateBridgeAccessRequest struct {
	UserLabel   string      `json:"userLabel"`   // e.g., "frontend-dev"
	Namespace   string      `json:"namespace"`   // Target namespace
	Permissions Permissions `json:"permissions"` // RBAC permissions
	Duration    string      `json:"duration"`    // e.g., "1h", "8h", "24h", "7d", or "0" for permanent
}

// CreateBridgeAccessResponse represents the response with the generated kubeconfig
type CreateBridgeAccessResponse struct {
	Kubeconfig     string `json:"kubeconfig"`
	ServiceAccount string `json:"serviceAccount"`
	Role           string `json:"role"`
	RoleBinding    string `json:"roleBinding"`
	ExpiresAt      string `json:"expiresAt,omitempty"` // Empty for permanent access
	Message        string `json:"message"`
}

// BridgeAccessUser represents a bridge-managed access user
type BridgeAccessUser struct {
	Name           string `json:"name"`
	Namespace      string `json:"namespace"`
	Username       string `json:"username"`
	CreatedAt      string `json:"createdAt"`
	ExpiresAt      string `json:"expiresAt,omitempty"` // Empty for permanent access
	ServiceAccount string `json:"serviceAccount"`
	Role           string `json:"role"`
	RoleBinding    string `json:"roleBinding"`
}

// ListBridgeAccessResponse represents the list of bridge access users
type ListBridgeAccessResponse struct {
	Users []BridgeAccessUser `json:"users"`
	Count int                `json:"count"`
}

var invalidNameChars = regexp.MustCompile("[^a-z0-9-]")

// sanitizeName converts a string to a valid Kubernetes resource name. The
// result is empty when the input has no letter or digit.
func sanitizeName(name string) string {
	// Convert to lowercase
	name = strings.ToLower(name)
	// Replace spaces and underscores with hyphens
	name = strings.ReplaceAll(name, " ", "-")
	name = strings.ReplaceAll(name, "_", "-")
	// Remove any characters that aren't alphanumeric or hyphens
	name = invalidNameChars.ReplaceAllString(name, "")
	// Remove leading/trailing hyphens
	name = strings.Trim(name, "-")
	// Limit length to 63 characters (K8s limit). Cutting can leave a hyphen
	// at the end, which neither a name nor a label value may end with.
	if len(name) > 63 {
		name = strings.TrimRight(name[:63], "-")
	}
	return name
}

// getBridgeLabels returns the standard Bridge labels
func getBridgeLabels(username string) map[string]string {
	// Format timestamp without colons as they're invalid in labels
	// Use format: 2006-01-02T15-04-05Z (RFC3339 with dashes instead of colons)
	timestamp := time.Now().UTC().Format("2006-01-02T15-04-05Z")
	return map[string]string{
		LabelManagedBy:  ManagedByBridge,
		LabelAccessUser: sanitizeName(username), // Sanitize username for label safety
		LabelCreatedAt:  timestamp,
	}
}

// parseDuration converts a duration string (e.g., "1h", "8h", "24h", "7d") to time.Duration
// Returns 0 for "0" or empty string (permanent access)
func parseDuration(durationStr string) (time.Duration, error) {
	if durationStr == "" || durationStr == "0" {
		return 0, nil // Permanent access
	}

	var duration time.Duration
	// Handle days (not natively supported by time.ParseDuration)
	if strings.HasSuffix(durationStr, "d") {
		daysStr := strings.TrimSuffix(durationStr, "d")
		days, err := time.ParseDuration(daysStr + "h")
		if err != nil || days > math.MaxInt64/24 || days < math.MinInt64/24 {
			return 0, fmt.Errorf("invalid duration: %s", durationStr)
		}
		// Convert hours to days (multiply by 24 since we parsed as hours)
		duration = days * 24
	} else {
		parsed, err := time.ParseDuration(durationStr)
		if err != nil {
			return 0, err
		}
		duration = parsed
	}

	// A negative duration would create access that has already expired.
	if duration < 0 {
		return 0, fmt.Errorf("duration must not be negative: %s", durationStr)
	}
	return duration, nil
}

// CreateAccess handles POST /api/v1/bridge/access
func (h *AccessHandler) CreateAccess(c *gin.Context) {
	var req CreateBridgeAccessRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if respondBodyTooLarge(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	// Validate request
	if req.UserLabel == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "userLabel is required",
		})
		return
	}
	if sanitizeName(req.UserLabel) == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "userLabel must contain at least one letter or digit",
		})
		return
	}
	if req.Namespace == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "namespace is required",
		})
		return
	}
	if len(req.Permissions.Resources) == 0 {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "at least one resource is required",
		})
		return
	}
	if len(req.Permissions.Verbs) == 0 {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "at least one verb is required",
		})
		return
	}

	// Parse duration
	duration, err := parseDuration(req.Duration)
	if err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_DURATION",
			Message: fmt.Sprintf("Invalid duration: %v", err),
		})
		return
	}
	if duration > 0 && duration < k8s.MinAccessTokenLifetime {
		// Refuse before anything is created: the cluster would reject the
		// token request after the ServiceAccount and Role already exist.
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_DURATION",
			Message: fmt.Sprintf("Invalid duration: Kubernetes does not issue tokens for less than %s", formatMinutes(k8s.MinAccessTokenLifetime)),
		})
		return
	}

	// One snapshot for the whole request: the objects, the token and the
	// server address in the kubeconfig must all belong to the same cluster,
	// also when the active context is switched while this runs.
	active, err := h.k8sService.ActiveClient(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	issueAccess(c, active.Clientset, active.Config, req, duration)
}

// formatMinutes renders a whole number of minutes, e.g. "10 minutes".
func formatMinutes(d time.Duration) string {
	return fmt.Sprintf("%d minutes", int(d/time.Minute))
}

// issueAccess creates the grant described by an already validated request in
// the cluster behind clientset and answers with its kubeconfig. When any step
// fails, everything this request created is removed again.
func issueAccess(c *gin.Context, clientset kubernetes.Interface, config *rest.Config, req CreateBridgeAccessRequest, duration time.Duration) {
	ctx := c.Request.Context()
	isPermanent := duration == 0

	// The answer contains a kubeconfig with a working token.
	c.Header("Cache-Control", "no-store")

	// Sanitize the user label for use in resource names
	baseName := sanitizeName(req.UserLabel)
	names := k8s.AccessNamesFor(baseName)

	// Calculate expiration time (for annotations). The cluster has the last
	// word on it when it issues the token in step D.
	var expiresAt time.Time
	var annotations map[string]string
	if !isPermanent {
		expiresAt = time.Now().Add(duration)
		annotations = map[string]string{
			AnnotationExpiresAt: expiresAt.Format(time.RFC3339),
		}
	}

	// Steps A-C (and the token Secret of a permanent grant)
	rollback, err := k8s.CreateAccessGrant(ctx, clientset, k8s.AccessGrant{
		BaseName:    baseName,
		Namespace:   req.Namespace,
		Labels:      getBridgeLabels(req.UserLabel),
		Annotations: annotations,
		Resources:   req.Permissions.Resources,
		Verbs:       req.Permissions.Verbs,
		Permanent:   isPermanent,
	})
	if err != nil {
		respondAccessCreateError(c, req, err)
		return
	}

	var token string
	var caData []byte

	if isPermanent {
		// Step D (Permanent): wait for the cluster to populate the token Secret
		token, caData, err = k8s.WaitForStoredAccessToken(ctx, clientset, req.Namespace, baseName)
		if errors.Is(err, k8s.ErrAccessTokenNotReady) {
			rollback()
			c.JSON(http.StatusInternalServerError, ErrorResponse{
				Error:   "TOKEN_NOT_READY",
				Message: "Token was not generated in time. The ServiceAccount may not be configured correctly.",
			})
			return
		}
		if err != nil {
			rollback()
			respondK8sErrorWithMessage(c, "TOKEN_NOT_READY", fmt.Sprintf("Failed to read the generated token: %v", err), err)
			return
		}
	} else {
		// Step D (Temporary): Use TokenRequest API for ephemeral token
		var tokenExpiry time.Time
		token, tokenExpiry, err = k8s.RequestAccessToken(ctx, clientset, req.Namespace, baseName, duration)
		if err != nil {
			rollback()
			respondK8sErrorWithMessage(c, "TOKEN_REQUEST_FAILED", fmt.Sprintf("Failed to create ephemeral token: %v", err), err)
			return
		}
		if err := k8s.AlignAccessExpiry(ctx, clientset, req.Namespace, baseName, expiresAt, tokenExpiry); err != nil {
			rollback()
			respondK8sErrorWithMessage(c, "EXPIRY_UPDATE_FAILED", fmt.Sprintf("The cluster issued a token with a different lifetime than requested, and the new expiry could not be recorded: %v", err), err)
			return
		}
		expiresAt = tokenExpiry
	}

	// Step E: Construct Kubeconfig
	kubeconfig, err := accessKubeconfig(config, req.UserLabel, req.Namespace, token, caData)
	if err != nil {
		rollback()
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "KUBECONFIG_FAILED",
			Message: fmt.Sprintf("Failed to construct kubeconfig: %v", err),
		})
		return
	}

	message := fmt.Sprintf("Successfully created Bridge access for '%s' in namespace '%s'", req.UserLabel, req.Namespace)
	expiresAtStr := ""
	if !isPermanent {
		expiresAtStr = expiresAt.Format(time.RFC3339)
		message += fmt.Sprintf(" (expires at %s)", expiresAtStr)
	}

	c.JSON(http.StatusOK, CreateBridgeAccessResponse{
		Kubeconfig:     kubeconfig,
		ServiceAccount: names.ServiceAccount,
		Role:           names.Role,
		RoleBinding:    names.RoleBinding,
		ExpiresAt:      expiresAtStr,
		Message:        message,
	})
}

// respondAccessCreateError answers for a grant whose objects could not be
// created. Nothing of the grant is left in the cluster at this point.
func respondAccessCreateError(c *gin.Context, req CreateBridgeAccessRequest, err error) {
	code := "CREATE_FAILED"
	message := err.Error()

	var createErr *k8s.AccessCreateError
	if errors.As(err, &createErr) {
		switch createErr.Kind {
		case "ServiceAccount":
			code = "CREATE_SA_FAILED"
		case "Role":
			code = "CREATE_ROLE_FAILED"
		case "RoleBinding":
			code = "CREATE_ROLEBINDING_FAILED"
		case "Secret":
			code = "CREATE_SECRET_FAILED"
		}
		if apierrors.IsAlreadyExists(err) {
			// Never reuse it: an existing Role keeps its old rules and an
			// existing ServiceAccount its old expiry, whatever was asked for now.
			message = fmt.Sprintf(
				"Access for '%s' cannot be created in namespace '%s': the %s '%s' already exists. Revoke the existing access first or use a different name.",
				req.UserLabel, req.Namespace, createErr.Kind, createErr.Name,
			)
		}
	}
	respondK8sErrorWithMessage(c, code, message, err)
}

// accessKubeconfig renders the kubeconfig for a grant in the cluster that
// config connects to. caData is the CA stored with a permanent token; without
// it the CA of the connection itself is embedded.
func accessKubeconfig(config *rest.Config, userLabel, namespace, token string, caData []byte) (string, error) {
	if config == nil {
		return "", errors.New("config not ready")
	}
	if len(caData) == 0 {
		clusterCA, err := k8s.ClusterCAData(config)
		if err != nil {
			return "", err
		}
		caData = clusterCA
	}
	return constructKubeconfig(config.Host, userLabel, namespace, token, caData)
}

// ListAccess handles GET /api/v1/bridge/access
func (h *AccessHandler) ListAccess(c *gin.Context) {
	ctx := c.Request.Context()
	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	// List all ServiceAccounts with Bridge label across all namespaces
	labelSelector := fmt.Sprintf("%s=%s", LabelManagedBy, ManagedByBridge)

	saList, err := clientset.CoreV1().ServiceAccounts("").List(ctx, metav1.ListOptions{
		LabelSelector: labelSelector,
	})
	if err != nil {
		respondK8sErrorWithMessage(c, "LIST_FAILED", fmt.Sprintf("Failed to list Bridge access users: %v", err), err)
		return
	}

	users := make([]BridgeAccessUser, 0, len(saList.Items))
	for _, sa := range saList.Items {
		// Extract info from labels
		username := sa.Labels[LabelAccessUser]
		createdAt := sa.Labels[LabelCreatedAt]
		if createdAt == "" {
			createdAt = sa.CreationTimestamp.Format(time.RFC3339)
		}

		// Extract expiration from annotations
		expiresAt := ""
		if sa.Annotations != nil {
			expiresAt = sa.Annotations[AnnotationExpiresAt]
		}

		// Derive resource names from SA name
		baseName := strings.TrimSuffix(sa.Name, "-sa")

		users = append(users, BridgeAccessUser{
			Name:           baseName,
			Namespace:      sa.Namespace,
			Username:       username,
			CreatedAt:      createdAt,
			ExpiresAt:      expiresAt,
			ServiceAccount: sa.Name,
			Role:           baseName + "-role",
			RoleBinding:    baseName + "-binding",
		})
	}

	c.JSON(http.StatusOK, ListBridgeAccessResponse{
		Users: users,
		Count: len(users),
	})
}

// RevokeAccess handles DELETE /api/v1/bridge/access/:namespace/:name
func (h *AccessHandler) RevokeAccess(c *gin.Context) {
	namespace := c.Param("namespace")
	name := c.Param("name")

	if namespace == "" || name == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "namespace and name are required",
		})
		return
	}

	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	revokeAccess(c, clientset, namespace, name)
}

// revokeAccess removes the grant with this base name from the cluster behind
// clientset.
func revokeAccess(c *gin.Context, clientset kubernetes.Interface, namespace, name string) {
	ctx := c.Request.Context()

	// Verify the SA has Bridge label before deleting. When the SA is gone,
	// other objects of the grant may still be there, left by a revocation that
	// did not finish; each of them is checked for the label on its own.
	_, lookupErr := k8s.GetAccessServiceAccount(ctx, clientset, namespace, name)
	if lookupErr != nil && !apierrors.IsNotFound(lookupErr) {
		respondAccessLookupError(c, namespace, name, "This ServiceAccount is not managed by Bridge and cannot be revoked", lookupErr)
		return
	}

	// A revocation that has started is finished even when the client goes
	// away. Stopping halfway would leave the ServiceAccount, which goes last,
	// and with it every token issued for the grant, in place.
	revokeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), accessRevokeTimeout)
	defer cancel()

	removed, errs := k8s.RevokeAccessGrant(revokeCtx, clientset, namespace, name)
	if len(errs) > 0 {
		deleteErrors := make([]string, 0, len(errs))
		for _, err := range errs {
			deleteErrors = append(deleteErrors, err.Error())
		}
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "PARTIAL_DELETE",
			Message: fmt.Sprintf("Some resources could not be deleted: %s. Revoke the access again to remove the rest.", strings.Join(deleteErrors, "; ")),
		})
		return
	}
	if removed == 0 && lookupErr != nil {
		// Nothing with this name exists at all.
		respondAccessLookupError(c, namespace, name, "", lookupErr)
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"message": fmt.Sprintf("Successfully revoked Bridge access for '%s' in namespace '%s'", name, namespace),
	})
}

// respondAccessLookupError answers for a grant whose ServiceAccount could not
// be used. Only a missing ServiceAccount is "not found"; a cluster that
// refuses or cannot be reached is reported as such.
func respondAccessLookupError(c *gin.Context, namespace, name, notManagedMessage string, err error) {
	switch {
	case apierrors.IsNotFound(err):
		c.JSON(http.StatusNotFound, ErrorResponse{
			Error:   "NOT_FOUND",
			Message: fmt.Sprintf("Bridge access user '%s' not found in namespace '%s'", name, namespace),
		})
	case errors.Is(err, k8s.ErrAccessNotManaged):
		c.JSON(http.StatusForbidden, ErrorResponse{
			Error:   "NOT_BRIDGE_MANAGED",
			Message: notManagedMessage,
		})
	default:
		respondK8sError(c, "KUBERNETES_ERROR", err)
	}
}

// constructKubeconfig builds a kubeconfig YAML string
func constructKubeconfig(serverURL, userLabel, namespace, token string, caCert []byte) (string, error) {
	// Base64 encode the CA certificate (kubeconfig expects base64 encoded data)
	caCertBase64 := base64.StdEncoding.EncodeToString(caCert)

	// Build kubeconfig structure
	kubeconfig := map[string]interface{}{
		"apiVersion": "v1",
		"kind":       "Config",
		"clusters": []map[string]interface{}{
			{
				"name": "cluster",
				"cluster": map[string]interface{}{
					"server":                     serverURL,
					"certificate-authority-data": caCertBase64,
				},
			},
		},
		"users": []map[string]interface{}{
			{
				"name": userLabel,
				"user": map[string]interface{}{
					"token": token,
				},
			},
		},
		"contexts": []map[string]interface{}{
			{
				"name": fmt.Sprintf("%s@cluster", userLabel),
				"context": map[string]interface{}{
					"cluster":   "cluster",
					"user":      userLabel,
					"namespace": namespace,
				},
			},
		},
		"current-context": fmt.Sprintf("%s@cluster", userLabel),
	}

	// Convert to YAML
	yamlBytes, err := yaml.Marshal(kubeconfig)
	if err != nil {
		return "", err
	}

	return string(yamlBytes), nil
}

// Legacy endpoint - keeping for backward compatibility
// GenerateKubeconfig handles POST /api/v1/access/generate
func (h *AccessHandler) GenerateKubeconfig(c *gin.Context) {
	h.CreateAccess(c)
}

// GetKubeconfigResponse represents the response for GetKubeconfig
type GetKubeconfigResponse struct {
	Kubeconfig string `json:"kubeconfig"`
	ExpiresAt  string `json:"expiresAt,omitempty"`
	Username   string `json:"username"`
	Namespace  string `json:"namespace"`
}

// GetKubeconfig handles GET /api/v1/bridge/access/:namespace/:name/kubeconfig
// Regenerates the kubeconfig for an existing service account
func (h *AccessHandler) GetKubeconfig(c *gin.Context) {
	namespace := c.Param("namespace")
	name := c.Param("name")

	if namespace == "" || name == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "namespace and name are required",
		})
		return
	}

	// One snapshot: the token and the server address in the kubeconfig must
	// belong to the same cluster.
	active, err := h.k8sService.ActiveClient(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	regenerateKubeconfig(c, active.Clientset, active.Config, namespace, name)
}

// regenerateKubeconfig answers with a kubeconfig for an existing grant in the
// cluster behind clientset.
func regenerateKubeconfig(c *gin.Context, clientset kubernetes.Interface, config *rest.Config, namespace, name string) {
	ctx := c.Request.Context()

	// Verify the SA exists and has Bridge label
	sa, err := k8s.GetAccessServiceAccount(ctx, clientset, namespace, name)
	if err != nil {
		respondAccessLookupError(c, namespace, name, "This ServiceAccount is not managed by Bridge", err)
		return
	}

	// Get username and expiration info
	username := sa.Labels[LabelAccessUser]
	if username == "" {
		username = name
	}
	expiresAt := sa.Annotations[AnnotationExpiresAt]
	isPermanent := expiresAt == ""

	// Check if expired
	var expiryTime time.Time
	if expiresAt != "" {
		if parsed, err := time.Parse(time.RFC3339, expiresAt); err == nil {
			if !time.Now().Before(parsed) {
				c.JSON(http.StatusGone, ErrorResponse{
					Error:   "TOKEN_EXPIRED",
					Message: "This access token has expired and is no longer valid",
				})
				return
			}
			expiryTime = parsed
		}
	}

	var token string
	var caData []byte

	// Permanent access has a stored token. Temporary access never has one, so
	// no Secret is looked up for it.
	if isPermanent {
		token, caData, err = k8s.StoredAccessToken(ctx, clientset, namespace, name)
		if err != nil {
			respondK8sErrorWithMessage(c, "TOKEN_REQUEST_FAILED", fmt.Sprintf("Failed to read the access token: %v", err), err)
			return
		}
	}

	// If no secret token found, generate a new ephemeral token
	if token == "" {
		// Use remaining time or default to 1 hour
		lifetime := time.Hour
		if !expiryTime.IsZero() {
			lifetime = time.Until(expiryTime)
			if lifetime < k8s.MinAccessTokenLifetime {
				c.JSON(http.StatusUnprocessableEntity, ErrorResponse{
					Error:   "TOKEN_REQUEST_FAILED",
					Message: fmt.Sprintf("This access expires in less than %s, which is shorter than any token Kubernetes issues. Create a new access grant instead.", formatMinutes(k8s.MinAccessTokenLifetime)),
				})
				return
			}
		}

		// The kubeconfig stops working when this token does, which may be
		// before the grant itself expires.
		var tokenExpiry time.Time
		token, tokenExpiry, err = k8s.RequestAccessToken(ctx, clientset, namespace, name, lifetime)
		if err != nil {
			respondK8sErrorWithMessage(c, "TOKEN_REQUEST_FAILED", fmt.Sprintf("Failed to generate ephemeral token: %v", err), err)
			return
		}
		expiresAt = tokenExpiry.Format(time.RFC3339)
	}

	// Construct the kubeconfig
	kubeconfig, err := accessKubeconfig(config, username, namespace, token, caData)
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "KUBECONFIG_FAILED",
			Message: fmt.Sprintf("Failed to construct kubeconfig: %v", err),
		})
		return
	}

	c.JSON(http.StatusOK, GetKubeconfigResponse{
		Kubeconfig: kubeconfig,
		ExpiresAt:  expiresAt,
		Username:   username,
		Namespace:  namespace,
	})
}
