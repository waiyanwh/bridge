package handlers

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/aws"
	"github.com/waiyan/bridge/internal/k8s"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/clientcmd/api"
)

// AWSSSOHandler handles AWS SSO operations using the isolated (Leapp-style) approach
type AWSSSOHandler struct {
	k8sService *k8s.Service
	ssoClient  *aws.SSOClient
	// reloadContext rebuilds the active connection if it is to the named
	// context. Replaced in tests.
	reloadContext func(ctx context.Context, contextName string) (reloaded bool, err error)
}

// NewAWSSSOHandler creates a new AWSSSOHandler
func NewAWSSSOHandler(k8sService *k8s.Service) *AWSSSOHandler {
	return &AWSSSOHandler{
		k8sService:    k8sService,
		ssoClient:     aws.NewSSOClient(),
		reloadContext: k8sService.GetManager().ReloadActiveContext,
	}
}

// ================== Request/Response Types ==================

// StartDeviceAuthRequest is the request for starting device authorization
type StartDeviceAuthRequest struct {
	StartUrl string `json:"startUrl" binding:"required"`
	Region   string `json:"region" binding:"required"`
}

// DeviceAuthResponse is returned after starting device authorization
type DeviceAuthResponse struct {
	UserCode                string `json:"userCode"`
	VerificationUri         string `json:"verificationUri"`
	VerificationUriComplete string `json:"verificationUriComplete"`
	ExpiresIn               int32  `json:"expiresIn"`
	Interval                int32  `json:"interval"`
	// AuthorizationId is passed to the complete call. The device code and the
	// client secret it stands for are not sent to the browser.
	AuthorizationId string `json:"authorizationId"`
}

// CompleteAuthRequest is the request for completing device authorization
type CompleteAuthRequest struct {
	AuthorizationId string `json:"authorizationId" binding:"required"`
}

// TokenResponse is returned after successful authorization
type TokenResponse struct {
	Success   bool      `json:"success"`
	Message   string    `json:"message"`
	ExpiresAt time.Time `json:"expiresAt"`
}

// AddSessionRequest is the request for adding a new SSO session
type AddSessionRequest struct {
	SessionName string `json:"sessionName" binding:"required"`
	StartUrl    string `json:"startUrl" binding:"required"`
	Region      string `json:"region" binding:"required"`
}

// SessionResponse represents an SSO session
type SessionResponse struct {
	Name        string                 `json:"name"`
	StartUrl    string                 `json:"startUrl"`
	Region      string                 `json:"region"`
	IsLoggedIn  bool                   `json:"isLoggedIn"`
	TokenExpiry *time.Time             `json:"tokenExpiry,omitempty"`
	LastSynced  *time.Time             `json:"lastSynced,omitempty"`
	Accounts    []AccountWithRolesResp `json:"accounts,omitempty"`
	// Renewable is true when Bridge renews the sign-in by itself. TokenExpiry
	// is then only when the current access token ends, not the sign-in.
	Renewable bool `json:"renewable,omitempty"`
	// SessionEnded is true when such a sign-in cannot be renewed any more. When
	// that happened is not known.
	SessionEnded bool `json:"sessionEnded,omitempty"`
}

// AccountWithRolesResp represents an account with its roles
type AccountWithRolesResp struct {
	AccountId   string   `json:"accountId"`
	AccountName string   `json:"accountName"`
	Email       string   `json:"email,omitempty"`
	Roles       []string `json:"roles"`
}

// SessionsListResponse is the response for listing sessions
type SessionsListResponse struct {
	Sessions []SessionResponse `json:"sessions"`
	Count    int               `json:"count"`
}

// MapContextRequest is the request for mapping a context to an AWS role
type MapContextRequest struct {
	ContextName string `json:"contextName" binding:"required"`
	SessionName string `json:"sessionName" binding:"required"`
	AccountId   string `json:"accountId" binding:"required"`
	RoleName    string `json:"roleName" binding:"required"`
}

// SyncSessionResponse is returned after the accounts of a session were loaded
type SyncSessionResponse struct {
	Success       bool   `json:"success"`
	Message       string `json:"message"`
	AccountsCount int    `json:"accountsCount"`
	// FailedAccounts are accounts AWS listed but whose roles could not be
	// read. Those with previousRolesKept are still part of the session, with
	// the roles of an earlier sync; the others are missing from it.
	FailedAccounts []aws.FailedAccount `json:"failedAccounts"`
}

func syncResponse(message string, session *aws.SSOSession, failed []aws.FailedAccount) SyncSessionResponse {
	if failed == nil {
		failed = []aws.FailedAccount{} // an array in the API, never null
	}
	return SyncSessionResponse{Success: true, Message: message, AccountsCount: len(session.Accounts), FailedAccounts: failed}
}

// MappingChangeResponse is returned after a context mapping was stored or
// deleted. The change is kept whatever became of the connection.
type MappingChangeResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	ConnectionResult
}

// ContextMappingResponse represents a context mapping
type ContextMappingResponse struct {
	ContextName string    `json:"contextName"`
	ClusterName string    `json:"clusterName"`
	SessionName string    `json:"sessionName"`
	AccountId   string    `json:"accountId"`
	AccountName string    `json:"accountName,omitempty"`
	RoleName    string    `json:"roleName"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// ContextMappingsResponse is the response for listing context mappings
type ContextMappingsResponse struct {
	Mappings []ContextMappingResponse `json:"mappings"`
	Count    int                      `json:"count"`
}

// ================== Handlers ==================

// CodeTokenStoreFailed is returned when AWS approved a sign-in but Bridge could
// not save its token, so the user is not signed in.
const CodeTokenStoreFailed = "TOKEN_STORE_FAILED"

// StartDeviceAuth handles POST /api/v1/aws/sso/device/start
// Initiates the device authorization flow
func (h *AWSSSOHandler) StartDeviceAuth(c *gin.Context) {
	var req StartDeviceAuthRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()

	result, err := h.ssoClient.StartDeviceAuthorization(ctx, req.StartUrl, req.Region)
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "DEVICE_AUTH_FAILED",
			Message: err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, DeviceAuthResponse{
		UserCode:                result.UserCode,
		VerificationUri:         result.VerificationUri,
		VerificationUriComplete: result.VerificationUriComplete,
		ExpiresIn:               result.ExpiresIn,
		Interval:                result.Interval,
		AuthorizationId:         result.ID,
	})
}

// CompleteDeviceAuth handles POST /api/v1/aws/sso/device/complete
// Completes the device authorization by polling for the token
func (h *AWSSSOHandler) CompleteDeviceAuth(c *gin.Context) {
	var req CompleteAuthRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	// Use a longer timeout for polling
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Minute)
	defer cancel()

	result, err := h.ssoClient.CompleteDeviceAuthorization(ctx, req.AuthorizationId)
	if err != nil {
		respondDeviceAuthError(c, err)
		return
	}

	c.JSON(http.StatusOK, TokenResponse{
		Success:   true,
		Message:   "Successfully authenticated",
		ExpiresAt: result.ExpiresAt,
	})
}

// respondDeviceAuthError answers for a sign-in that did not complete.
func respondDeviceAuthError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, aws.ErrDeviceAuthorizationNotFound):
		c.JSON(http.StatusNotFound, ErrorResponse{
			Error:   "AUTHORIZATION_NOT_FOUND",
			Message: "This AWS sign-in is no longer active. Start it again to get a new code.",
		})
	case errors.Is(err, aws.ErrTokenNotStored):
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   CodeTokenStoreFailed,
			Message: err.Error() + ". Check that Bridge can write there, then sign in again.",
		})
	default:
		c.JSON(http.StatusUnauthorized, ErrorResponse{
			Error:   "TOKEN_CREATION_FAILED",
			Message: err.Error(),
		})
	}
}

// CheckAuthStatus handles GET /api/v1/aws/sso/device/status
// Checks if device authorization is complete (non-blocking)
func (h *AWSSSOHandler) CheckAuthStatus(c *gin.Context) {
	startUrl := c.Query("startUrl")
	if startUrl == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "startUrl is required",
		})
		return
	}

	status, err := h.ssoClient.GetSessionStatus(startUrl)
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "STATUS_CHECK_FAILED",
			Message: err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"isLoggedIn":  status.IsLoggedIn,
		"tokenExpiry": status.TokenExpiry,
		"renewable":   status.Renewable,
	})
}

// AddSession handles POST /api/v1/aws/sso/sessions
// Adds a new SSO session and syncs its accounts
func (h *AWSSSOHandler) AddSession(c *gin.Context) {
	var req AddSessionRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Minute)
	defer cancel()

	session, failed, err := h.ssoClient.SyncSession(ctx, req.SessionName, req.StartUrl, req.Region)
	if err != nil {
		// Check if it's a login required error
		if isLoginRequiredError(err) {
			c.JSON(http.StatusUnauthorized, ErrorResponse{
				Error:   "SSO_LOGIN_REQUIRED",
				Message: err.Error(),
			})
			return
		}
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "SYNC_FAILED",
			Message: err.Error(),
		})
		return
	}

	// Generate Bridge config file
	if err := h.ssoClient.GenerateBridgeConfig(c.Request.Context()); err != nil {
		// Non-fatal, just log
		fmt.Printf("Warning: failed to generate Bridge config: %v\n", err)
	}

	c.JSON(http.StatusOK, syncResponse(fmt.Sprintf("Session '%s' added with %d accounts", req.SessionName, len(session.Accounts)), session, failed))
}

// ListSessions handles GET /api/v1/aws/sso/sessions
// Lists all SSO sessions with their accounts
func (h *AWSSSOHandler) ListSessions(c *gin.Context) {
	sessions, err := h.ssoClient.ListSessions()
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "LIST_SESSIONS_FAILED",
			Message: err.Error(),
		})
		return
	}

	var response []SessionResponse
	for _, s := range sessions {
		// Check login status
		status, _ := h.ssoClient.GetSessionStatus(s.StartUrl)

		var accounts []AccountWithRolesResp
		for _, acc := range s.Accounts {
			accounts = append(accounts, AccountWithRolesResp{
				AccountId:   acc.AccountId,
				AccountName: acc.AccountName,
				Email:       acc.EmailAddr,
				Roles:       acc.Roles,
			})
		}

		var tokenExpiry *time.Time
		var lastSynced *time.Time
		if !s.TokenExpiry.IsZero() {
			tokenExpiry = &s.TokenExpiry
		}
		if !s.LastSynced.IsZero() {
			lastSynced = &s.LastSynced
		}

		response = append(response, SessionResponse{
			Name:        s.Name,
			StartUrl:    s.StartUrl,
			Region:      s.Region,
			IsLoggedIn:  status != nil && status.IsLoggedIn,
			TokenExpiry: tokenExpiry,
			LastSynced:  lastSynced,
			Accounts:    accounts,

			Renewable:    status != nil && status.Renewable,
			SessionEnded: status != nil && status.SessionEnded,
		})
	}

	c.JSON(http.StatusOK, SessionsListResponse{
		Sessions: response,
		Count:    len(response),
	})
}

// SyncSession handles POST /api/v1/aws/sso/sessions/:name/sync
// Re-syncs accounts for an existing session
func (h *AWSSSOHandler) SyncSession(c *gin.Context) {
	sessionName := c.Param("name")
	if sessionName == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "Session name is required",
		})
		return
	}

	// Get existing session to retrieve startUrl and region
	existingSession, err := h.ssoClient.GetSession(sessionName)
	if err != nil {
		c.JSON(http.StatusNotFound, ErrorResponse{
			Error:   "SESSION_NOT_FOUND",
			Message: fmt.Sprintf("Session '%s' not found", sessionName),
		})
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Minute)
	defer cancel()

	session, failed, err := h.ssoClient.SyncSession(ctx, sessionName, existingSession.StartUrl, existingSession.Region)
	if err != nil {
		if isLoginRequiredError(err) {
			c.JSON(http.StatusUnauthorized, ErrorResponse{
				Error:   "SSO_LOGIN_REQUIRED",
				Message: err.Error(),
			})
			return
		}
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "SYNC_FAILED",
			Message: err.Error(),
		})
		return
	}

	// Regenerate Bridge config
	h.ssoClient.GenerateBridgeConfig(c.Request.Context())

	c.JSON(http.StatusOK, syncResponse(fmt.Sprintf("Session '%s' synced with %d accounts", sessionName, len(session.Accounts)), session, failed))
}

// DeleteSession handles DELETE /api/v1/aws/sso/sessions/:name
// Removes an SSO session
func (h *AWSSSOHandler) DeleteSession(c *gin.Context) {
	sessionName := c.Param("name")
	if sessionName == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "Session name is required",
		})
		return
	}

	if err := h.ssoClient.DeleteSession(sessionName); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			c.JSON(http.StatusNotFound, ErrorResponse{
				Error:   "SESSION_NOT_FOUND",
				Message: fmt.Sprintf("Session '%s' not found", sessionName),
			})
			return
		}
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "DELETE_FAILED",
			Message: err.Error(),
		})
		return
	}

	// Regenerate Bridge config
	h.ssoClient.GenerateBridgeConfig(c.Request.Context())

	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": fmt.Sprintf("Session '%s' deleted", sessionName),
	})
}

// applyMapping makes a stored or deleted mapping take effect when its context
// is the active one: the connection was built with the previous identity.
//
// The mapping has already changed, so the reload is not cancelled together with
// the request; otherwise closing the page would leave the old identity in use.
// ReloadActiveContext limits how long it takes.
func (h *AWSSSOHandler) applyMapping(c *gin.Context, contextName string) ConnectionResult {
	return connectionResult(h.reloadContext(context.WithoutCancel(c.Request.Context()), contextName))
}

// MapContext handles POST /api/v1/aws/sso/bridge/context-mapping
// Maps a Kubernetes context to an AWS SSO role
func (h *AWSSSOHandler) MapContext(c *gin.Context) {
	var req MapContextRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: err.Error(),
		})
		return
	}

	// Get session to retrieve startUrl and region
	session, err := h.ssoClient.GetSession(req.SessionName)
	if err != nil {
		c.JSON(http.StatusNotFound, ErrorResponse{
			Error:   "SESSION_NOT_FOUND",
			Message: fmt.Sprintf("Session '%s' not found", req.SessionName),
		})
		return
	}

	// Store the mapping
	storage := aws.NewStorage()
	mapping := aws.ContextMapping{
		ContextName: req.ContextName,
		SessionName: req.SessionName,
		AccountId:   req.AccountId,
		RoleName:    req.RoleName,
		StartUrl:    session.StartUrl,
		Region:      session.Region,
	}

	if err := storage.SetContextMapping(mapping); err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "MAPPING_FAILED",
			Message: err.Error(),
		})
		return
	}

	// Update kubeconfig to use Bridge's config. Bridge itself does not need
	// that edit, so the stored mapping is applied also when it failed.
	updateErr := h.updateKubeconfigForBridge(req.ContextName, session)
	connection := h.applyMapping(c, req.ContextName)
	if updateErr != nil {
		c.JSON(http.StatusInternalServerError, struct {
			ErrorResponse
			ConnectionResult
		}{
			ErrorResponse{Error: "KUBECONFIG_UPDATE_FAILED", Message: updateErr.Error()},
			connection,
		})
		return
	}

	c.JSON(http.StatusOK, MappingChangeResponse{
		Success:          true,
		Message:          fmt.Sprintf("Context '%s' mapped to %s/%s", req.ContextName, req.AccountId, req.RoleName),
		ConnectionResult: connection,
	})
}

// ListContextMappings handles GET /api/v1/aws/sso/context-mappings
// Lists all context to AWS role mappings
func (h *AWSSSOHandler) ListContextMappings(c *gin.Context) {
	storage := aws.NewStorage()
	mappings, err := storage.GetContextMappings()
	if err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "LIST_MAPPINGS_FAILED",
			Message: err.Error(),
		})
		return
	}

	// Get cluster names from kubeconfig
	manager := h.k8sService.GetManager()
	contexts, _ := manager.ListContexts()
	contextToCluster := make(map[string]string)
	for _, ctx := range contexts {
		contextToCluster[ctx.Name] = ctx.Cluster
	}

	// Get account names from sessions
	sessions, _ := h.ssoClient.ListSessions()
	accountNames := make(map[string]string)
	for _, s := range sessions {
		for _, acc := range s.Accounts {
			accountNames[acc.AccountId] = acc.AccountName
		}
	}

	var response []ContextMappingResponse
	for _, m := range mappings.Mappings {
		response = append(response, ContextMappingResponse{
			ContextName: m.ContextName,
			ClusterName: contextToCluster[m.ContextName],
			SessionName: m.SessionName,
			AccountId:   m.AccountId,
			AccountName: accountNames[m.AccountId],
			RoleName:    m.RoleName,
			UpdatedAt:   m.UpdatedAt,
		})
	}

	c.JSON(http.StatusOK, ContextMappingsResponse{
		Mappings: response,
		Count:    len(response),
	})
}

// DeleteContextMapping handles DELETE /api/v1/aws/sso/bridge/context-mapping/*contextName
// Removes a context mapping
// Uses wildcard (*) to handle context names containing slashes (e.g., ARNs like arn:aws:eks:region:account:cluster/name)
func (h *AWSSSOHandler) DeleteContextMapping(c *gin.Context) {
	contextName := c.Param("contextName")
	// Gin wildcard parameters include the leading slash, so strip it
	if strings.HasPrefix(contextName, "/") {
		contextName = contextName[1:]
	}

	if contextName == "" {
		c.JSON(http.StatusBadRequest, ErrorResponse{
			Error:   "INVALID_REQUEST",
			Message: "Context name is required",
		})
		return
	}

	storage := aws.NewStorage()
	if err := storage.DeleteContextMapping(contextName); err != nil {
		c.JSON(http.StatusInternalServerError, ErrorResponse{
			Error:   "DELETE_FAILED",
			Message: err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, MappingChangeResponse{
		Success:          true,
		Message:          fmt.Sprintf("Mapping for context '%s' deleted", contextName),
		ConnectionResult: h.applyMapping(c, contextName),
	})
}

// userOfContext returns the name of the user entry of a context and the
// kubeconfig file that defines it. KUBECONFIG may list several files, and the
// context and its user need not be in the same one.
func userOfContext(contextName string) (userName, kubeconfigPath string, err error) {
	config, err := clientcmd.NewDefaultClientConfigLoadingRules().Load()
	if err != nil {
		return "", "", fmt.Errorf("failed to load kubeconfig: %w", err)
	}
	ctx, exists := config.Contexts[contextName]
	if !exists {
		return "", "", fmt.Errorf("context '%s' not found", contextName)
	}
	user, exists := config.AuthInfos[ctx.AuthInfo]
	if !exists {
		return "", "", fmt.Errorf("user '%s' not found", ctx.AuthInfo)
	}
	return ctx.AuthInfo, user.LocationOfOrigin, nil
}

// updateKubeconfigForBridge updates the kubeconfig to use Bridge's managed config
func (h *AWSSSOHandler) updateKubeconfigForBridge(contextName string, session *aws.SSOSession) error {
	userName, kubeconfigPath, err := userOfContext(contextName)
	if err != nil {
		return err
	}

	// Create backup
	if err := createBackup(kubeconfigPath); err != nil {
		return fmt.Errorf("failed to create backup: %w", err)
	}

	// Load kubeconfig
	config, err := clientcmd.LoadFromFile(kubeconfigPath)
	if err != nil {
		return fmt.Errorf("failed to load kubeconfig: %w", err)
	}

	// Find the user
	user, exists := config.AuthInfos[userName]
	if !exists {
		return fmt.Errorf("user '%s' not found", userName)
	}

	// Check if this user has exec config
	if user.Exec == nil {
		return fmt.Errorf("user '%s' does not have exec config", userName)
	}

	// Update exec env to use Bridge's config
	bridgeConfigPath := aws.GetBridgeConfigPath()

	// Remove old AWS_PROFILE and AWS_CONFIG_FILE if present
	var newEnv []api.ExecEnvVar
	for _, env := range user.Exec.Env {
		if env.Name != "AWS_PROFILE" && env.Name != "AWS_CONFIG_FILE" && env.Name != "AWS_SSO_SESSION" {
			newEnv = append(newEnv, env)
		}
	}

	// Add Bridge-managed env vars
	newEnv = append(newEnv, api.ExecEnvVar{
		Name:  "AWS_CONFIG_FILE",
		Value: bridgeConfigPath,
	})
	newEnv = append(newEnv, api.ExecEnvVar{
		Name:  "AWS_SSO_SESSION",
		Value: session.Name,
	})

	user.Exec.Env = newEnv

	// Write back
	return clientcmd.WriteToFile(*config, kubeconfigPath)
}

// Helper to check for login required errors
func isLoginRequiredError(err error) bool {
	if err == nil || errors.Is(err, aws.ErrRenewalFailed) {
		return false // the sign-in is still there; trying again is enough
	}
	if errors.Is(err, aws.ErrSignInRequired) {
		return true
	}
	errStr := err.Error()
	return strings.Contains(errStr, "no valid token") ||
		strings.Contains(errStr, "token expired") ||
		strings.Contains(errStr, "login") ||
		strings.Contains(errStr, "UnauthorizedException")
}

// GetBridgeConfigPath returns the path to Bridge's managed AWS config
func GetBridgeConfigPath() string {
	homeDir, _ := os.UserHomeDir()
	return filepath.Join(homeDir, ".bridge", "aws", "config")
}
