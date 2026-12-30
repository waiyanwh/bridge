package api

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/api/handlers"
	"github.com/waiyan/bridge/internal/api/middleware"
	"github.com/waiyan/bridge/internal/k8s"
	"github.com/waiyan/bridge/internal/protection"
	"github.com/waiyan/bridge/internal/streams"
	"github.com/waiyan/bridge/internal/tunnel"
)

// DefaultBodyLimit is the request body limit of every API route that has no
// entry in BodyLimits.
const DefaultBodyLimit = 1 << 20

// BodyLimits returns the request body limits of the routes that need more
// than DefaultBodyLimit, keyed by route pattern, for middleware.BodyLimit.
func BodyLimits() map[string]int64 {
	return map[string]int64{
		"/api/v1/yaml/:resourceType/:namespace/:name": handlers.MaxYAMLBodyBytes,
		"/api/v1/system/save-file":                    handlers.MaxSaveFileBodyBytes,
	}
}

// NoStoreRoutes returns the patterns of the routes whose responses contain
// credentials or secret values (or, for YAML and Helm, may contain them). They
// must not end up in a browser's disk cache.
func NoStoreRoutes() []string {
	return []string{
		"/api/v1/secrets/:namespace/:name/reveal",
		"/api/v1/yaml/:resourceType/:namespace/:name",
		"/api/v1/bridge/access/:namespace/:name/kubeconfig",
		"/api/v1/helm/releases/:namespace/:name",
		"/api/v1/helm/releases/:namespace/:name/values",
	}
}

// Options is everything the API routes depend on.
type Options struct {
	// K8sService is the shared, context-aware Kubernetes client. Required.
	K8sService *k8s.Service

	// Tunnels manages port forwards. One is created when nil.
	Tunnels *tunnel.Manager

	// Streams tracks the open log and exec WebSockets so they can be closed
	// when the context is switched or the server shuts down. A private
	// registry is used when nil.
	Streams *streams.Registry

	// Protection knows the protected contexts. The routes only report and
	// change it; middleware.ProtectionGuard enforces it. One that uses
	// Bridge's own directory is created when nil.
	Protection *protection.Store

	// CheckOrigin decides whether a WebSocket handshake's Origin is
	// acceptable. When nil only same-origin handshakes are accepted.
	CheckOrigin func(r *http.Request) bool

	// System describes the running process (version, desktop shell).
	System handlers.SystemOptions
}

// SetupRoutes configures all API routes
//
// A route that can change the cluster needs nothing special to be refused in a
// protected context, see ChangesCluster; one that cannot, and is not a GET,
// has to be listed there.
func SetupRoutes(router *gin.Engine, opts Options) {
	k8sService := opts.K8sService

	registry := opts.Streams
	if registry == nil {
		registry = streams.NewRegistry()
	}
	streamOptions := handlers.StreamOptions{Registry: registry, CheckOrigin: opts.CheckOrigin}

	protections := opts.Protection
	if protections == nil {
		protections = protection.NewStore()
	}

	// Create handlers
	podHandler := handlers.NewPodHandler(k8sService)
	logsHandler := handlers.NewLogsHandler(k8sService, streamOptions)
	nodeHandler := handlers.NewNodeHandler(k8sService)
	execHandler := handlers.NewExecHandler(k8sService, streamOptions)
	configHandler := handlers.NewConfigHandler(k8sService)
	namespaceHandler := handlers.NewNamespaceHandler(k8sService)
	workloadHandler := handlers.NewWorkloadHandler(k8sService)
	networkHandler := handlers.NewNetworkHandler(k8sService)
	storageHandler := handlers.NewStorageHandler(k8sService)
	rbacHandler := handlers.NewRBACHandler(k8sService)
	clusterHandler := handlers.NewClusterHandler(k8sService)
	helmHandler := handlers.NewHelmHandler(k8sService.GetManager())
	accessHandler := handlers.NewAccessHandler(k8sService)
	contextHandler := handlers.NewContextHandler(k8sService, protections)
	topologyHandler := handlers.NewTopologyHandler(k8sService)
	workloadActionsHandler := handlers.NewWorkloadActionsHandler(k8sService)
	dashboardHandler := handlers.NewDashboardHandler(k8sService)
	systemHandler := handlers.NewSystemHandler(opts.System)

	// Create tunnel manager and handler. A tunnel captures the cluster
	// connection when it is created.
	tunnelManager := opts.Tunnels
	if tunnelManager == nil {
		tunnelManager = tunnel.NewManager(k8sService)
	}
	tunnelHandler := handlers.NewTunnelHandler(tunnelManager)

	// Looks its client up per request, so it follows context switches.
	yamlHandler := handlers.NewYAMLHandler(k8sService)

	crdHandler := handlers.NewCRDHandler(k8sService)

	awsHandler := handlers.NewAWSHandler(k8sService)
	awsSSOHandler := handlers.NewAWSSSOHandler(k8sService)

	// API v1 group with ETag middleware for caching
	// The ETag middleware automatically skips WebSocket/streaming endpoints
	v1 := router.Group("/api/v1")
	v1.Use(middleware.ETag(NoStoreRoutes()...))
	{
		// System endpoints (Bridge itself, and its desktop shell when there is one)
		v1.GET("/system/info", systemHandler.GetInfo)
		v1.POST("/system/open-external", systemHandler.OpenExternal)
		v1.POST("/system/save-file", systemHandler.SaveFile)
		v1.POST("/system/appearance", systemHandler.SetAppearance)

		// Context endpoints (cluster switching)
		v1.GET("/contexts", contextHandler.ListContexts)
		v1.GET("/contexts/current", contextHandler.GetCurrentContext)
		v1.POST("/contexts/switch", contextHandler.SwitchContext)
		v1.POST("/contexts/reload", contextHandler.ReloadContext)
		v1.POST("/contexts/unlock", contextHandler.UnlockContext)
		v1.POST("/contexts/lock", contextHandler.LockContext)
		v1.PUT("/contexts/protection", contextHandler.SetContextProtection)

		// Namespace endpoints
		v1.GET("/namespaces", namespaceHandler.ListNamespaces)

		// Pod endpoints
		v1.GET("/pods", podHandler.ListPods)
		v1.GET("/pods/:namespace/:name", podHandler.GetPod)

		// WebSocket endpoints
		v1.GET("/pods/:namespace/:name/logs", logsHandler.StreamLogs)
		v1.GET("/logs/stream", logsHandler.StreamAggregatedLogs)
		v1.GET("/exec", execHandler.Exec)

		// Node endpoints
		v1.GET("/nodes", nodeHandler.ListNodes)

		// Workload endpoints
		v1.GET("/deployments", workloadHandler.ListDeployments)
		v1.GET("/statefulsets", workloadHandler.ListStatefulSets)
		v1.GET("/daemonsets", workloadHandler.ListDaemonSets)
		v1.GET("/cronjobs", workloadHandler.ListCronJobs)

		// Workload actions (write operations)
		v1.POST("/workloads/:kind/:namespace/:name/restart", workloadActionsHandler.RestartWorkload)
		v1.POST("/workloads/:kind/:namespace/:name/scale", workloadActionsHandler.ScaleWorkload)
		v1.POST("/cronjobs/:namespace/:name/suspend", workloadActionsHandler.SuspendCronJob)

		// Network endpoints
		v1.GET("/services", networkHandler.ListServices)
		v1.GET("/ingresses", networkHandler.ListIngresses)
		v1.GET("/networkpolicies", networkHandler.ListNetworkPolicies)

		// Storage endpoints
		v1.GET("/pvcs", storageHandler.ListPVCs)
		v1.GET("/pvs", storageHandler.ListPVs)
		v1.GET("/storageclasses", storageHandler.ListStorageClasses)

		// RBAC endpoints
		v1.GET("/serviceaccounts", rbacHandler.ListServiceAccounts)
		v1.GET("/roles", rbacHandler.ListRoles)
		v1.GET("/rolebindings", rbacHandler.ListRoleBindings)
		v1.GET("/clusterroles", rbacHandler.ListClusterRoles)
		v1.GET("/clusterrolebindings", rbacHandler.ListClusterRoleBindings)

		// Cluster endpoints
		v1.GET("/hpa", clusterHandler.ListHPA)
		v1.GET("/events", clusterHandler.ListEvents)

		// Tunnel endpoints (port forwarding)
		v1.POST("/tunnels", tunnelHandler.CreateTunnel)
		v1.GET("/tunnels", tunnelHandler.ListTunnels)
		v1.GET("/tunnels/:id", tunnelHandler.GetTunnel)
		v1.DELETE("/tunnels/:id", tunnelHandler.DeleteTunnel)

		// Helm endpoints
		v1.GET("/helm/releases", helmHandler.ListReleases)
		v1.GET("/helm/releases/:namespace/:name", helmHandler.GetRelease)
		v1.GET("/helm/releases/:namespace/:name/values", helmHandler.GetReleaseValues)
		v1.GET("/helm/releases/:namespace/:name/history", helmHandler.GetReleaseHistory)

		// ConfigMap endpoints
		v1.GET("/configmaps", configHandler.ListConfigMaps)
		v1.GET("/configmaps/:namespace/:name", configHandler.GetConfigMap)

		// Secret endpoints (secure: list only shows metadata)
		v1.GET("/secrets", configHandler.ListSecrets)
		v1.GET("/secrets/:namespace/:name", configHandler.GetSecret)
		v1.GET("/secrets/:namespace/:name/reveal", configHandler.RevealSecret)

		// YAML endpoints (generic resource editing)
		v1.GET("/yaml/:resourceType/:namespace/:name", yamlHandler.GetYAML)
		v1.PUT("/yaml/:resourceType/:namespace/:name", yamlHandler.ApplyYAML)

		// Legacy access endpoint (backward compatibility)
		v1.POST("/access/generate", accessHandler.GenerateKubeconfig)

		// Bridge access lifecycle endpoints
		v1.POST("/bridge/access", accessHandler.CreateAccess)
		v1.GET("/bridge/access", accessHandler.ListAccess)
		v1.GET("/bridge/access/:namespace/:name/kubeconfig", accessHandler.GetKubeconfig)
		v1.DELETE("/bridge/access/:namespace/:name", accessHandler.RevokeAccess)

		// Topology endpoint
		v1.GET("/bridge/topology", topologyHandler.GetTopology)

		// Dashboard endpoints
		v1.GET("/dashboard/stats", dashboardHandler.GetStats)

		// Resource Quotas
		v1.GET("/resourcequotas/:namespace", namespaceHandler.GetResourceQuotas)

		// CRD endpoints (Custom Resource Definitions)
		v1.GET("/crds", crdHandler.ListCRDGroups)
		v1.GET("/custom/:group/:version/:resource", crdHandler.ListCustomResources)

		// AWS profile endpoints (legacy - for backward compatibility)
		v1.GET("/aws/profiles", awsHandler.ListAWSProfiles)
		v1.POST("/aws/sso-login", awsHandler.SSOLogin)

		// AWS SSO sync endpoints (legacy)
		v1.GET("/aws/sso/sessions", awsHandler.ListSSOSessions)
		v1.POST("/aws/sso/sync", awsHandler.SyncSSOAccounts)
		v1.POST("/aws/sso/login", awsHandler.SSOLoginWithSession)

		// System/context AWS profile mapping (legacy)
		v1.GET("/system/context/aws-mappings", awsHandler.ListContextAWSMappings)
		v1.POST("/system/context/aws-profile", awsHandler.SetContextAWSProfile)

		// AWS SSO Isolated Mode (Leapp-style) - new endpoints
		// Device authorization flow
		v1.POST("/aws/sso/device/start", awsSSOHandler.StartDeviceAuth)
		v1.POST("/aws/sso/device/complete", awsSSOHandler.CompleteDeviceAuth)
		v1.GET("/aws/sso/device/status", awsSSOHandler.CheckAuthStatus)

		// Session management (Bridge-managed, isolated from ~/.aws/config)
		v1.GET("/aws/sso/bridge/sessions", awsSSOHandler.ListSessions)
		v1.POST("/aws/sso/bridge/sessions", awsSSOHandler.AddSession)
		v1.POST("/aws/sso/bridge/sessions/:name/sync", awsSSOHandler.SyncSession)
		v1.DELETE("/aws/sso/bridge/sessions/:name", awsSSOHandler.DeleteSession)

		// Context to AWS role mapping (Bridge-managed)
		v1.GET("/aws/sso/bridge/context-mappings", awsSSOHandler.ListContextMappings)
		v1.POST("/aws/sso/bridge/context-mapping", awsSSOHandler.MapContext)
		// Use wildcard (*) to capture context names containing slashes (e.g., ARNs)
		v1.DELETE("/aws/sso/bridge/context-mapping/*contextName", awsSSOHandler.DeleteContextMapping)
	}

	// Health check endpoint
	router.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{"status": "ok"})
	})
}
