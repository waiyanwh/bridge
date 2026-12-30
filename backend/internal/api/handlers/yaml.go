package handlers

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/dynamic"
)

// MaxYAMLBodyBytes is the largest request body ApplyYAML accepts. A single
// Kubernetes object cannot be larger than about 1.5 MiB in etcd; the rest is
// room for JSON string escaping.
const MaxYAMLBodyBytes = 4 << 20

// CodeSecretsNotEditable is returned for Secrets requested through the generic
// resource endpoints. Their values are only available through the reveal
// endpoint, which the user has to ask for explicitly.
const CodeSecretsNotEditable = "SECRETS_NOT_EDITABLE"

// CodeResourceVersionRequired is returned for a YAML document without the
// metadata.resourceVersion it was opened with.
const CodeResourceVersionRequired = "RESOURCE_VERSION_REQUIRED"

// YAMLHandler handles YAML view/edit requests
type YAMLHandler struct {
	k8sService *k8s.Service
}

// NewYAMLHandler creates a new YAMLHandler. The cluster client is looked up on
// every request, so the handler always works on the active context.
func NewYAMLHandler(k8sService *k8s.Service) *YAMLHandler {
	return &YAMLHandler{
		k8sService: k8sService,
	}
}

// GetYAMLResponse represents the YAML response
type GetYAMLResponse struct {
	YAML         string `json:"yaml"`
	ResourceType string `json:"resourceType"`
	Name         string `json:"name"`
	Namespace    string `json:"namespace"`
}

// ApplyYAMLRequest represents the request to apply YAML
type ApplyYAMLRequest struct {
	YAML string `json:"yaml"`
}

// getGVR returns the GroupVersionResource for a resource type
func getGVR(resourceType string) (schema.GroupVersionResource, bool) {
	resourceMap := map[string]schema.GroupVersionResource{
		// Workloads
		"pods":         {Group: "", Version: "v1", Resource: "pods"},
		"pod":          {Group: "", Version: "v1", Resource: "pods"},
		"deployments":  {Group: "apps", Version: "v1", Resource: "deployments"},
		"deployment":   {Group: "apps", Version: "v1", Resource: "deployments"},
		"statefulsets": {Group: "apps", Version: "v1", Resource: "statefulsets"},
		"statefulset":  {Group: "apps", Version: "v1", Resource: "statefulsets"},
		"daemonsets":   {Group: "apps", Version: "v1", Resource: "daemonsets"},
		"daemonset":    {Group: "apps", Version: "v1", Resource: "daemonsets"},
		"replicasets":  {Group: "apps", Version: "v1", Resource: "replicasets"},
		"replicaset":   {Group: "apps", Version: "v1", Resource: "replicasets"},
		"cronjobs":     {Group: "batch", Version: "v1", Resource: "cronjobs"},
		"cronjob":      {Group: "batch", Version: "v1", Resource: "cronjobs"},
		"jobs":         {Group: "batch", Version: "v1", Resource: "jobs"},
		"job":          {Group: "batch", Version: "v1", Resource: "jobs"},

		// Autoscaling
		"horizontalpodautoscalers": {Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"},
		"horizontalpodautoscaler":  {Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"},
		"hpa":                      {Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers"},

		// Network
		"services":        {Group: "", Version: "v1", Resource: "services"},
		"service":         {Group: "", Version: "v1", Resource: "services"},
		"ingresses":       {Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"},
		"ingress":         {Group: "networking.k8s.io", Version: "v1", Resource: "ingresses"},
		"networkpolicies": {Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"},
		"networkpolicy":   {Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies"},

		// Storage
		"persistentvolumeclaims": {Group: "", Version: "v1", Resource: "persistentvolumeclaims"},
		"persistentvolumeclaim":  {Group: "", Version: "v1", Resource: "persistentvolumeclaims"},
		"pvc":                    {Group: "", Version: "v1", Resource: "persistentvolumeclaims"},
		"persistentvolumes":      {Group: "", Version: "v1", Resource: "persistentvolumes"},
		"persistentvolume":       {Group: "", Version: "v1", Resource: "persistentvolumes"},
		"pv":                     {Group: "", Version: "v1", Resource: "persistentvolumes"},
		"storageclasses":         {Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"},
		"storageclass":           {Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"},

		// Configuration
		"configmaps": {Group: "", Version: "v1", Resource: "configmaps"},
		"configmap":  {Group: "", Version: "v1", Resource: "configmaps"},
		"secrets":    {Group: "", Version: "v1", Resource: "secrets"},
		"secret":     {Group: "", Version: "v1", Resource: "secrets"},

		// Access
		"serviceaccounts":     {Group: "", Version: "v1", Resource: "serviceaccounts"},
		"serviceaccount":      {Group: "", Version: "v1", Resource: "serviceaccounts"},
		"roles":               {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles"},
		"role":                {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles"},
		"rolebindings":        {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings"},
		"rolebinding":         {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings"},
		"clusterroles":        {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"},
		"clusterrole":         {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"},
		"clusterrolebindings": {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"},
		"clusterrolebinding":  {Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"},

		// Cluster
		"nodes":      {Group: "", Version: "v1", Resource: "nodes"},
		"node":       {Group: "", Version: "v1", Resource: "nodes"},
		"namespaces": {Group: "", Version: "v1", Resource: "namespaces"},
		"namespace":  {Group: "", Version: "v1", Resource: "namespaces"},
	}

	gvr, ok := resourceMap[strings.ToLower(resourceType)]
	return gvr, ok
}

// isNamespaced returns whether a resource type is namespaced
func isNamespaced(resourceType string) bool {
	clusterScoped := map[string]bool{
		"nodes":               true,
		"node":                true,
		"namespaces":          true,
		"namespace":           true,
		"persistentvolumes":   true,
		"persistentvolume":    true,
		"pv":                  true,
		"storageclasses":      true,
		"storageclass":        true,
		"clusterroles":        true,
		"clusterrole":         true,
		"clusterrolebindings": true,
		"clusterrolebinding":  true,
	}
	return !clusterScoped[strings.ToLower(resourceType)]
}

// checkGenericResource decides whether a resource may be read or written
// through the generic endpoints (YAML and custom resources). It writes the
// error response and returns false for Secrets, and for names that are not
// valid in an API path: something like ".." as the group would address another
// API than the one it is checked as.
func checkGenericResource(c *gin.Context, gvr schema.GroupVersionResource) bool {
	if (gvr.Group != "" && len(validation.IsDNS1123Subdomain(gvr.Group)) > 0) ||
		len(validation.IsDNS1123Label(gvr.Version)) > 0 ||
		len(validation.IsDNS1123Label(gvr.Resource)) > 0 {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_RESOURCE_TYPE",
			Message: "Invalid API group, version or resource name.",
		})
		return false
	}
	if gvr.Group == "" && gvr.Resource == "secrets" {
		c.JSON(http.StatusForbidden, ErrorResponse{
			Error:   CodeSecretsNotEditable,
			Message: "Secrets cannot be viewed or edited as YAML, because that would show every value. Open the secret and use Reveal to see its values.",
		})
		return false
	}
	return true
}

// resourceRef maps the route and query parameters of a YAML request to the
// object they name. It writes the error response and returns false when the
// resource type is not supported or may not be used here.
func (h *YAMLHandler) resourceRef(c *gin.Context) (k8s.ResourceRef, bool) {
	resourceType := c.Param("resourceType")
	namespace := c.Param("namespace")

	// Check for CRD group/version query params
	group := c.Query("group")
	version := c.Query("version")

	var gvr schema.GroupVersionResource
	namespaced := true

	if group != "" && version != "" {
		// CRD resource - use dynamic GVR from query params
		gvr = schema.GroupVersionResource{
			Group:    group,
			Version:  version,
			Resource: resourceType,
		}
		// For CRDs the scope is not known here: namespaced when a namespace is given.
	} else {
		// Standard resource - use static mapping
		var ok bool
		gvr, ok = getGVR(resourceType)
		if !ok {
			c.JSON(http.StatusBadRequest, ErrorResponse{
				Error:   "INVALID_RESOURCE_TYPE",
				Message: "Unsupported resource type: " + resourceType,
			})
			return k8s.ResourceRef{}, false
		}
		namespaced = isNamespaced(resourceType)
	}

	if !checkGenericResource(c, gvr) {
		return k8s.ResourceRef{}, false
	}

	// The route always has a namespace segment; "_" stands for "none".
	if !namespaced || namespace == "_" {
		namespace = ""
	}

	return k8s.ResourceRef{GVR: gvr, Namespace: namespace, Name: c.Param("name")}, true
}

// GetYAML handles GET /api/v1/yaml/:resourceType/:namespace/:name
func (h *YAMLHandler) GetYAML(c *gin.Context) {
	ref, ok := h.resourceRef(c)
	if !ok {
		return
	}

	client, err := h.k8sService.DynamicClient(c.Request.Context())
	if err != nil {
		respondK8sError(c, "CLIENT_ERROR", err)
		return
	}

	manifest, err := k8s.GetResourceYAML(c.Request.Context(), client, ref)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, GetYAMLResponse{
		YAML:         manifest,
		ResourceType: c.Param("resourceType"),
		Name:         ref.Name,
		Namespace:    c.Param("namespace"),
	})
}

// ApplyYAML handles PUT /api/v1/yaml/:resourceType/:namespace/:name
func (h *YAMLHandler) ApplyYAML(c *gin.Context) {
	ref, ok := h.resourceRef(c)
	if !ok {
		return
	}

	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, MaxYAMLBodyBytes)

	var req ApplyYAMLRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		if respondBodyTooLarge(c, err) {
			return
		}
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "Invalid request body: " + err.Error(),
		})
		return
	}

	// Looked up now, not when the handler was created: the edit must go to
	// the cluster that is active for this request.
	client, err := h.k8sService.DynamicClient(c.Request.Context())
	if err != nil {
		respondK8sError(c, "CLIENT_ERROR", err)
		return
	}

	applyYAML(c, client, ref, req.YAML)
}

// applyYAML updates the object in the cluster behind client and answers.
func applyYAML(c *gin.Context, client dynamic.Interface, ref k8s.ResourceRef, manifest string) {
	updatedResource, err := k8s.ApplyResourceYAML(c.Request.Context(), client, ref, manifest)
	if err != nil {
		if errors.Is(err, k8s.ErrMissingResourceVersion) {
			c.JSON(http.StatusBadRequest, ErrorResponse{
				Error:   CodeResourceVersionRequired,
				Message: "The metadata.resourceVersion line is missing. Put it back, or reload the YAML: Bridge needs it to make sure nobody else changed the object since you opened it.",
			})
			return
		}
		if apierrors.IsConflict(err) {
			respondK8sErrorWithMessage(c, CodeConflict,
				ref.Name+" was changed by someone or something else since you opened it. Nothing was applied. Reload the latest version and make your changes again.", err)
			return
		}
		if errors.Is(err, k8s.ErrInvalidManifest) {
			c.JSON(http.StatusBadRequest, ErrorResponse{
				Error:   "YAML_ERROR",
				Message: "Invalid YAML: " + strings.TrimPrefix(err.Error(), k8s.ErrInvalidManifest.Error()+": "),
			})
			return
		}
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"message": "Resource updated successfully",
		"name":    updatedResource.GetName(),
	})
}
