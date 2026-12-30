package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/protection"
)

// ContextHandler handles context-related API requests
type ContextHandler struct {
	k8sService *k8s.Service
	protection *protection.Store
}

// NewContextHandler creates a new ContextHandler
func NewContextHandler(k8sService *k8s.Service, protection *protection.Store) *ContextHandler {
	return &ContextHandler{
		k8sService: k8sService,
		protection: protection,
	}
}

// SwitchContextRequest represents the request body for switching context
type SwitchContextRequest struct {
	ContextName string `json:"contextName" binding:"required"`
}

// ContextListResponse represents the response for listing contexts
type ContextListResponse struct {
	Contexts       []ContextListItem `json:"contexts"`
	CurrentContext string            `json:"currentContext"`
	CurrentCluster string            `json:"currentCluster"`
	CurrentServer  string            `json:"currentServer"`
	Count          int               `json:"count"`
	// ProtectionError says why the user's own list of protected contexts is
	// not in effect.
	ProtectionError string `json:"protectionError,omitempty"`
}

// ListContexts handles GET /api/v1/contexts
func (h *ContextHandler) ListContexts(c *gin.Context) {
	manager := h.k8sService.GetManager()

	contexts, err := manager.ListContexts()
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "LIST_CONTEXTS_FAILED",
			Message: err.Error(),
		})
		return
	}

	protections := h.protection.Snapshot()
	items := make([]ContextListItem, 0, len(contexts))
	for _, info := range contexts {
		items = append(items, ContextListItem{ContextInfo: info, ProtectionInfo: protectionInfo(protections.State(info.Name))})
	}

	currentContext, currentCluster, currentServer := manager.GetClusterInfo()

	c.JSON(http.StatusOK, ContextListResponse{
		Contexts:        items,
		CurrentContext:  currentContext,
		CurrentCluster:  currentCluster,
		CurrentServer:   currentServer,
		Count:           len(contexts),
		ProtectionError: protectionProblem(protections.Err()),
	})
}

// SwitchContext handles POST /api/v1/contexts/switch
func (h *ContextHandler) SwitchContext(c *gin.Context) {
	var req SwitchContextRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	manager := h.k8sService.GetManager()

	if err := manager.SwitchContext(c.Request.Context(), req.ContextName); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "SWITCH_FAILED",
			Message: err.Error(),
		})
		return
	}

	currentContext, currentCluster, currentServer := manager.GetClusterInfo()

	c.JSON(http.StatusOK, gin.H{
		"message":        "Successfully switched context",
		"currentContext": currentContext,
		"currentCluster": currentCluster,
		"currentServer":  currentServer,
	})
}

// Values of ConnectionResult.Connection.
const (
	// connectionReconnected: the active connection was rebuilt.
	connectionReconnected = "reconnected"
	// connectionUnchanged: another context is active, so there was nothing to
	// rebuild. The change applies when the context is switched to.
	connectionUnchanged = "unchanged"
	// connectionFailed: the active connection could not be rebuilt and the
	// previous one is still in use.
	connectionFailed = "failed"
)

// ConnectionResult says what a change to a context did to the active
// connection.
type ConnectionResult struct {
	Connection string `json:"connection"`
	// ReconnectError is the reason when Connection is "failed".
	ReconnectError string `json:"reconnectError,omitempty"`
}

func connectionResult(reloaded bool, err error) ConnectionResult {
	switch {
	case err != nil:
		return ConnectionResult{Connection: connectionFailed, ReconnectError: err.Error()}
	case reloaded:
		return ConnectionResult{Connection: connectionReconnected}
	default:
		return ConnectionResult{Connection: connectionUnchanged}
	}
}

// ReloadContext handles POST /api/v1/contexts/reload
//
// It rebuilds the connection to the named context if that is the active one.
// Unlike a switch to the same name it never changes which context is active, so
// it is safe to send from a view that may be out of date.
func (h *ContextHandler) ReloadContext(c *gin.Context) {
	var req SwitchContextRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	reloaded, err := h.k8sService.GetManager().ReloadActiveContext(c.Request.Context(), req.ContextName)
	if err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "RECONNECT_FAILED",
			Message: err.Error(),
		})
		return
	}
	c.JSON(http.StatusOK, connectionResult(reloaded, nil))
}

// GetCurrentContext handles GET /api/v1/contexts/current
func (h *ContextHandler) GetCurrentContext(c *gin.Context) {
	manager := h.k8sService.GetManager()
	currentContext, currentCluster, currentServer := manager.GetClusterInfo()

	c.JSON(http.StatusOK, gin.H{
		"context": currentContext,
		"cluster": currentCluster,
		"server":  currentServer,
	})
}
