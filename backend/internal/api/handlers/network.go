package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
)

// NetworkHandler handles network-related HTTP requests
type NetworkHandler struct {
	k8sService *k8s.Service
}

// NewNetworkHandler creates a new NetworkHandler
func NewNetworkHandler(k8sService *k8s.Service) *NetworkHandler {
	return &NetworkHandler{
		k8sService: k8sService,
	}
}

// ListServicesResponse response for listing services
type ListServicesResponse struct {
	Services  []k8s.ServiceInfo `json:"services"`
	Namespace string            `json:"namespace"`
	Count     int               `json:"count"`
	// EndpointsAvailable is false when endpoint readiness could not be read. The
	// services then come without endpoint counts.
	EndpointsAvailable bool `json:"endpointsAvailable"`
}

// ListIngressesResponse response for listing ingresses
type ListIngressesResponse struct {
	Ingresses []k8s.IngressInfo `json:"ingresses"`
	Namespace string            `json:"namespace"`
	Count     int               `json:"count"`
}

// ListNetworkPoliciesResponse response for listing network policies
type ListNetworkPoliciesResponse struct {
	NetworkPolicies []k8s.NetworkPolicyInfo `json:"networkPolicies"`
	Namespace       string                  `json:"namespace"`
	Count           int                     `json:"count"`
}

// ListServices handles GET /api/v1/services
func (h *NetworkHandler) ListServices(c *gin.Context) {
	namespace := c.DefaultQuery("namespace", "default")

	var ns string
	if namespace == "" || namespace == "all" {
		ns = ""
	} else {
		ns = namespace
	}

	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	list, err := k8s.ListServices(c.Request.Context(), clientset, ns)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	displayNs := namespace
	if namespace == "" {
		displayNs = "all"
	}

	c.JSON(http.StatusOK, ListServicesResponse{
		Services:           list.Services,
		Namespace:          displayNs,
		Count:              len(list.Services),
		EndpointsAvailable: list.EndpointsAvailable,
	})
}

// ListIngresses handles GET /api/v1/ingresses
func (h *NetworkHandler) ListIngresses(c *gin.Context) {
	namespace := c.DefaultQuery("namespace", "default")

	var ns string
	if namespace == "" || namespace == "all" {
		ns = ""
	} else {
		ns = namespace
	}

	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	result, err := k8s.ListIngresses(c.Request.Context(), clientset, ns)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	displayNs := namespace
	if namespace == "" {
		displayNs = "all"
	}

	c.JSON(http.StatusOK, ListIngressesResponse{
		Ingresses: result,
		Namespace: displayNs,
		Count:     len(result),
	})
}

// ListNetworkPolicies handles GET /api/v1/networkpolicies
func (h *NetworkHandler) ListNetworkPolicies(c *gin.Context) {
	namespace := c.DefaultQuery("namespace", "default")

	var ns string
	if namespace == "" || namespace == "all" {
		ns = ""
	} else {
		ns = namespace
	}

	clientset, err := h.k8sService.GetClientset(c.Request.Context())
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	result, err := k8s.ListNetworkPolicies(c.Request.Context(), clientset, ns)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	displayNs := namespace
	if namespace == "" {
		displayNs = "all"
	}

	c.JSON(http.StatusOK, ListNetworkPoliciesResponse{
		NetworkPolicies: result,
		Namespace:       displayNs,
		Count:           len(result),
	})
}
