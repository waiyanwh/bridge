package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/protection"
)

const (
	// CodeContextNotFound: the kubeconfig has no context with that name.
	CodeContextNotFound = "CONTEXT_NOT_FOUND"
	// CodeContextNotProtected: there is nothing to unlock.
	CodeContextNotProtected = "CONTEXT_NOT_PROTECTED"
	// CodeProtectionNotSaved: the user's decision could not be stored.
	CodeProtectionNotSaved = "PROTECTION_NOT_SAVED"
)

const (
	minUnlockMinutes     = int(protection.MinUnlock / time.Minute)
	maxUnlockMinutes     = int(protection.MaxUnlock / time.Minute)
	defaultUnlockMinutes = int(protection.DefaultUnlock / time.Minute)
)

// ProtectionInfo is the protection of a context as the API reports it.
type ProtectionInfo struct {
	Protected bool `json:"protected"`
	// ProtectedBy is "default" or "user", and null when not protected.
	ProtectedBy *protection.Source `json:"protectedBy"`
	// UnlockedUntil is RFC 3339, and left out when the context is not unlocked.
	UnlockedUntil string `json:"unlockedUntil,omitempty"`
}

func protectionInfo(state protection.State) ProtectionInfo {
	info := ProtectionInfo{Protected: state.Protected}
	if state.Protected {
		info.ProtectedBy = &state.By
	}
	if !state.UnlockedUntil.IsZero() {
		info.UnlockedUntil = state.UnlockedUntil.UTC().Format(time.RFC3339)
	}
	return info
}

// ContextListItem is one context of the kubeconfig with its protection.
type ContextListItem struct {
	k8s.ContextInfo
	ProtectionInfo
}

// ContextProtectionResponse answers the requests that change the protection
// of one context.
type ContextProtectionResponse struct {
	ContextName string `json:"contextName"`
	ProtectionInfo
}

// protectionProblem explains why the user's decisions are not in effect, or
// returns "" when they are.
func protectionProblem(err error) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, protection.ErrDamaged):
		return fmt.Sprintf("Every context is treated as protected: %v. Correct the file or delete it.", err)
	default:
		return fmt.Sprintf("Only contexts with a production name are protected: %v.", err)
	}
}

// bindJSON reads the request body into req, or answers 400.
func bindJSON(c *gin.Context, req any) bool {
	err := c.ShouldBindJSON(req)
	if err == nil {
		return true
	}
	if !respondBodyTooLarge(c, err) {
		respondInvalidRequest(c, err.Error())
	}
	return false
}

func respondInvalidRequest(c *gin.Context, message string) {
	c.JSON(http.StatusBadRequest, ErrorResponse{Error: "INVALID_REQUEST", Message: message})
}

// requireContext answers 404, and returns false, when the kubeconfig has no
// context with this name.
func (h *ContextHandler) requireContext(c *gin.Context, name string) bool {
	contexts, err := h.k8sService.GetManager().ListContexts()
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{Error: "LIST_CONTEXTS_FAILED", Message: err.Error()})
		return false
	}
	for _, info := range contexts {
		if info.Name == name {
			return true
		}
	}
	c.JSON(http.StatusNotFound, ErrorResponse{
		Error:   CodeContextNotFound,
		Message: fmt.Sprintf("The kubeconfig has no context called %q.", name),
	})
	return false
}

func respondProtection(c *gin.Context, name string, state protection.State) {
	c.JSON(http.StatusOK, ContextProtectionResponse{ContextName: name, ProtectionInfo: protectionInfo(state)})
}

// UnlockContextRequest is the body of POST /api/v1/contexts/unlock.
type UnlockContextRequest struct {
	ContextName string `json:"contextName" binding:"required"`
	// Minutes is 1 to 60, and 15 when left out.
	Minutes *int `json:"minutes"`
}

// UnlockContext handles POST /api/v1/contexts/unlock
//
// The context is always named: "the active one" could be another context by
// the time the request arrives.
func (h *ContextHandler) UnlockContext(c *gin.Context) {
	var req UnlockContextRequest
	if !bindJSON(c, &req) {
		return
	}
	minutes := defaultUnlockMinutes
	if req.Minutes != nil {
		minutes = *req.Minutes
	}
	// Checked as a number of minutes: a huge one would overflow a Duration.
	if minutes < minUnlockMinutes || minutes > maxUnlockMinutes {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_DURATION",
			Message: fmt.Sprintf("minutes must be a whole number from %d to %d.", minUnlockMinutes, maxUnlockMinutes),
		})
		return
	}
	if !h.requireContext(c, req.ContextName) {
		return
	}

	state, err := h.protection.Unlock(req.ContextName, time.Duration(minutes)*time.Minute)
	if errors.Is(err, protection.ErrNotProtected) {
		c.JSON(http.StatusConflict, ErrorResponse{
			Error:   CodeContextNotProtected,
			Message: fmt.Sprintf("%q is not protected, so there is nothing to unlock.", req.ContextName),
		})
		return
	}
	if err != nil {
		respondInvalidRequest(c, err.Error())
		return
	}
	respondProtection(c, req.ContextName, state)
}

// LockContext handles POST /api/v1/contexts/lock
//
// It does not check that the kubeconfig still has the context: locking must
// always work.
func (h *ContextHandler) LockContext(c *gin.Context) {
	var req SwitchContextRequest
	if !bindJSON(c, &req) {
		return
	}
	state, err := h.protection.Lock(req.ContextName)
	if err != nil {
		respondInvalidRequest(c, err.Error())
		return
	}
	respondProtection(c, req.ContextName, state)
}

// SetContextProtectionRequest is the body of PUT /api/v1/contexts/protection.
type SetContextProtectionRequest struct {
	ContextName string `json:"contextName" binding:"required"`
	// Protected is true, false, or null for the default rule. It is kept raw
	// because a missing value must not be taken for null.
	Protected json.RawMessage `json:"protected"`
}

func (r SetContextProtectionRequest) decision() (protected *bool, ok bool) {
	switch string(bytes.TrimSpace(r.Protected)) {
	case "true":
		value := true
		return &value, true
	case "false":
		value := false
		return &value, true
	case "null":
		return nil, true
	}
	return nil, false
}

// SetContextProtection handles PUT /api/v1/contexts/protection
func (h *ContextHandler) SetContextProtection(c *gin.Context) {
	var req SetContextProtectionRequest
	if !bindJSON(c, &req) {
		return
	}
	protected, ok := req.decision()
	if !ok {
		respondInvalidRequest(c, "protected must be true, false, or null for the default rule.")
		return
	}
	if !h.requireContext(c, req.ContextName) {
		return
	}

	state, err := h.protection.SetProtected(req.ContextName, protected)
	if err != nil {
		message := fmt.Sprintf("The change was not saved: %v.", err)
		if errors.Is(err, protection.ErrDamaged) {
			message += " Correct the file or delete it, then try again."
		}
		c.JSON(http.StatusInternalServerError, ErrorResponse{Error: CodeProtectionNotSaved, Message: message})
		return
	}
	respondProtection(c, req.ContextName, state)
}
