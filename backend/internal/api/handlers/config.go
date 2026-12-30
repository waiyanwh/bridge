package handlers

import (
	"encoding/base64"
	"net/http"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
)

// ConfigHandler handles ConfigMap and Secret related HTTP requests
type ConfigHandler struct {
	k8sService *k8s.Service
}

// NewConfigHandler creates a new ConfigHandler
func NewConfigHandler(k8sService *k8s.Service) *ConfigHandler {
	return &ConfigHandler{
		k8sService: k8sService,
	}
}

// SecretReveal represents revealed secret data
type SecretReveal struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	// Data holds every value: text as it is, and a value that is not valid
	// UTF-8 in the encoding Binary gives for its key.
	Data map[string]string `json:"data"`
	// Binary describes the values that are not text, by key.
	Binary map[string]BinarySecretValue `json:"binary,omitempty"`
}

// BinarySecretValue describes how a value that is not text is sent.
type BinarySecretValue struct {
	Encoding string `json:"encoding"` // always "base64"
	Size     int    `json:"size"`     // bytes, before encoding
}

// ConfigMapDetailResponse response for getting a configmap with references
type ConfigMapDetailResponse struct {
	k8s.ConfigMapInfo
	ReferencedBy []k8s.ResourceReference `json:"referencedBy"`
	// Unchecked lists the kinds that could not be searched for references.
	Unchecked []string `json:"unchecked"`
}

// SecretDetailResponse response for getting a secret with references
type SecretDetailResponse struct {
	Name         string                  `json:"name"`
	Namespace    string                  `json:"namespace"`
	Type         string                  `json:"type"`
	Keys         []string                `json:"keys"`
	Age          string                  `json:"age"`
	ReferencedBy []k8s.ResourceReference `json:"referencedBy"`
	// Unchecked lists the kinds that could not be searched for references.
	Unchecked []string `json:"unchecked"`
}

// ListConfigMapsResponse response for listing configmaps
type ListConfigMapsResponse struct {
	ConfigMaps []k8s.ConfigMapInfo `json:"configMaps"`
	Namespace  string              `json:"namespace"`
	Count      int                 `json:"count"`
}

// ListSecretsResponse response for listing secrets
type ListSecretsResponse struct {
	Secrets   []k8s.SecretInfo `json:"secrets"`
	Namespace string           `json:"namespace"`
	Count     int              `json:"count"`
}

// namespaceScope reads the namespace of a list request. Like the other lists,
// "all" and an empty value both mean every namespace. It returns the namespace
// to list ("" for all) and the name to report in the response.
func namespaceScope(c *gin.Context) (namespace, label string) {
	namespace = c.DefaultQuery("namespace", "default")
	if namespace == "" || namespace == "all" {
		return "", "all"
	}
	return namespace, namespace
}

// ListConfigMaps handles GET /api/v1/configmaps
func (h *ConfigHandler) ListConfigMaps(c *gin.Context) {
	namespace, label := namespaceScope(c)

	configMaps, err := h.k8sService.ListConfigMaps(c.Request.Context(), namespace)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, ListConfigMapsResponse{
		ConfigMaps: configMaps,
		Namespace:  label,
		Count:      len(configMaps),
	})
}

// GetConfigMap handles GET /api/v1/configmaps/:namespace/:name
func (h *ConfigHandler) GetConfigMap(c *gin.Context) {
	namespace := c.Param("namespace")
	name := c.Param("name")

	configMap, err := h.k8sService.GetConfigMap(c.Request.Context(), namespace, name)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	// Find references
	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}
	references := k8s.FindConfigMapReferences(c.Request.Context(), clientset, namespace, name)

	c.JSON(http.StatusOK, ConfigMapDetailResponse{
		ConfigMapInfo: *configMap,
		ReferencedBy:  references.Found,
		Unchecked:     references.Unchecked,
	})
}

// GetSecret handles GET /api/v1/secrets/:namespace/:name (metadata only, with references)
func (h *ConfigHandler) GetSecret(c *gin.Context) {
	namespace := c.Param("namespace")
	name := c.Param("name")

	secrets, err := h.k8sService.ListSecrets(c.Request.Context(), namespace)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	// Find the specific secret
	var secretInfo *k8s.SecretInfo
	for _, s := range secrets {
		if s.Namespace == namespace && s.Name == name {
			secretInfo = &s
			break
		}
	}

	if secretInfo == nil {
		c.JSON(http.StatusNotFound, ErrorResponse{
			Error:   "NOT_FOUND",
			Message: "Secret not found",
		})
		return
	}

	// Find references
	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}
	references := k8s.FindSecretReferences(c.Request.Context(), clientset, namespace, name)

	c.JSON(http.StatusOK, SecretDetailResponse{
		Name:         secretInfo.Name,
		Namespace:    secretInfo.Namespace,
		Type:         secretInfo.Type,
		Keys:         secretInfo.Keys,
		Age:          secretInfo.Age,
		ReferencedBy: references.Found,
		Unchecked:    references.Unchecked,
	})
}

// ListSecrets handles GET /api/v1/secrets
// Security: Does NOT return secret data, only metadata
func (h *ConfigHandler) ListSecrets(c *gin.Context) {
	namespace, label := namespaceScope(c)

	secrets, err := h.k8sService.ListSecrets(c.Request.Context(), namespace)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, ListSecretsResponse{
		Secrets:   secrets,
		Namespace: label,
		Count:     len(secrets),
	})
}

// RevealSecret handles GET /api/v1/secrets/:namespace/:name/reveal
// Security: Explicitly reveals secret data - should be protected/audited
func (h *ConfigHandler) RevealSecret(c *gin.Context) {
	namespace := c.Param("namespace")
	name := c.Param("name")

	secret, err := h.k8sService.GetSecret(c.Request.Context(), namespace, name)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	data, binary := revealValues(secret.Data)
	c.JSON(http.StatusOK, SecretReveal{
		Name:      name,
		Namespace: namespace,
		Data:      data,
		Binary:    binary,
	})
}

// revealValues prepares secret values (raw bytes from client-go) for JSON. A
// JSON string cannot carry bytes that are not UTF-8: encoding/json would
// replace them silently, so such a value is sent as base64 and described in
// binary.
func revealValues(values map[string][]byte) (data map[string]string, binary map[string]BinarySecretValue) {
	data = make(map[string]string, len(values))
	binary = map[string]BinarySecretValue{}
	for key, value := range values {
		if utf8.Valid(value) {
			data[key] = string(value)
			continue
		}
		data[key] = base64.StdEncoding.EncodeToString(value)
		binary[key] = BinarySecretValue{Encoding: "base64", Size: len(value)}
	}
	return data, binary
}
