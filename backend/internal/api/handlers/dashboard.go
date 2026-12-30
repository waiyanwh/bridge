package handlers

import (
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	corev1 "k8s.io/api/core/v1"
)

// DashboardHandler handles dashboard-related HTTP requests
type DashboardHandler struct {
	k8sService *k8s.Service
}

// NewDashboardHandler creates a new DashboardHandler
func NewDashboardHandler(k8sService *k8s.Service) *DashboardHandler {
	return &DashboardHandler{
		k8sService: k8sService,
	}
}

// ClusterHealthStatus represents the cluster health information
type ClusterHealthStatus struct {
	Status     string `json:"status"` // "Healthy", "Degraded", or "Unknown" when nodes could not be listed
	TotalNodes int    `json:"totalNodes"`
	ReadyNodes int    `json:"readyNodes"`
	NotReady   int    `json:"notReady"`
}

// AccessStats represents the access statistics
type AccessStats struct {
	ActiveUsers  int `json:"activeUsers"`
	ExpiringSoon int `json:"expiringSoon"` // Within 24 hours
	Permanent    int `json:"permanent"`
}

// ResourceUsage represents resource usage statistics
type ResourceUsage struct {
	Usage      string `json:"usage"`      // e.g., "4500m" or "12Gi"
	Capacity   string `json:"capacity"`   // e.g., "16000m" or "32Gi"
	Percentage int    `json:"percentage"` // 0-100
}

// DashboardStatsResponse represents the dashboard stats response. A count of a
// kind named in Unavailable is 0 because it is not known, not because there
// are none.
type DashboardStatsResponse struct {
	ClusterHealth  ClusterHealthStatus `json:"clusterHealth"`
	NamespaceCount int                 `json:"namespaceCount"`
	AccessStats    AccessStats         `json:"accessStats"`
	// CPU and Memory compare usage and capacity of the same nodes: those that
	// report metrics. They cover the cluster only when NodesWithMetrics equals
	// ClusterHealth.TotalNodes.
	CPU              *ResourceUsage `json:"cpu,omitempty"`
	Memory           *ResourceUsage `json:"memory,omitempty"`
	NodesWithMetrics int            `json:"nodesWithMetrics"`

	k8s.Availability
}

// GetStats handles GET /api/v1/dashboard/stats
func (h *DashboardHandler) GetStats(c *gin.Context) {
	ctx := c.Request.Context()
	clientset, err := h.k8sService.GetClientset(ctx)
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	resources, err := k8s.ListOverviewResources(ctx, clientset)
	if err != nil {
		// Answering "Healthy" with zero nodes would tell the user the opposite
		// of what happened.
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, dashboardStats(resources, time.Now()))
}

// dashboardStats summarises the resources of the overview.
func dashboardStats(resources *k8s.OverviewResources, now time.Time) DashboardStatsResponse {
	stats := DashboardStatsResponse{
		ClusterHealth:  clusterHealth(resources.Nodes),
		NamespaceCount: len(resources.Namespaces),
		AccessStats:    accessStats(resources.AccessAccounts, now),
		Availability:   resources.Availability,
	}
	if slices.Contains(resources.Unavailable, k8s.OverviewNodes) {
		stats.ClusterHealth.Status = "Unknown"
	}
	stats.CPU, stats.Memory, stats.NodesWithMetrics = clusterUsage(resources.Nodes, resources.NodeUsage)
	return stats
}

// clusterHealth counts the nodes that are ready.
func clusterHealth(nodes []corev1.Node) ClusterHealthStatus {
	health := ClusterHealthStatus{Status: "Healthy", TotalNodes: len(nodes)}
	for _, node := range nodes {
		isReady := false
		for _, condition := range node.Status.Conditions {
			if condition.Type == corev1.NodeReady && condition.Status == corev1.ConditionTrue {
				isReady = true
				break
			}
		}
		if isReady {
			health.ReadyNodes++
		} else {
			health.NotReady++
		}
	}
	if health.NotReady > 0 {
		health.Status = "Degraded"
	}
	return health
}

// clusterUsage adds up usage and capacity over the nodes that report metrics.
// Counting the capacity of the others would make the reporting nodes look
// emptier than they are. Both results are nil when no node reports.
func clusterUsage(nodes []corev1.Node, usage k8s.NodeUsage) (cpu, memory *ResourceUsage, nodesWithMetrics int) {
	var cpuUsage, cpuCapacity int64 // millicores
	var memUsage, memCapacity int64 // bytes
	for _, node := range nodes {
		measured, ok := usage[node.Name]
		if !ok {
			continue
		}
		nodesWithMetrics++
		cpuUsage += measured.Cpu().MilliValue()
		memUsage += measured.Memory().Value()
		cpuCapacity += node.Status.Capacity.Cpu().MilliValue()
		memCapacity += node.Status.Capacity.Memory().Value()
	}

	if cpuCapacity > 0 {
		cpu = &ResourceUsage{
			Usage:      fmt.Sprintf("%dm", cpuUsage),
			Capacity:   fmt.Sprintf("%dm", cpuCapacity),
			Percentage: int((cpuUsage * 100) / cpuCapacity),
		}
	}
	if memCapacity > 0 {
		const gib = 1024 * 1024 * 1024
		memory = &ResourceUsage{
			Usage:      fmt.Sprintf("%.1fGi", float64(memUsage)/gib),
			Capacity:   fmt.Sprintf("%.1fGi", float64(memCapacity)/gib),
			Percentage: int((memUsage * 100) / memCapacity),
		}
	}
	return cpu, memory, nodesWithMetrics
}

// accessStats counts the access grants that are still valid at now.
func accessStats(accounts []corev1.ServiceAccount, now time.Time) AccessStats {
	stats := AccessStats{}
	for _, sa := range accounts {
		expiresAtStr := sa.Annotations[AnnotationExpiresAt]
		if expiresAtStr == "" {
			stats.ActiveUsers++
			stats.Permanent++
			continue
		}
		expiresAt, err := time.Parse(time.RFC3339, expiresAtStr)
		if err != nil || !expiresAt.After(now) {
			continue
		}
		stats.ActiveUsers++
		if expiresAt.Before(now.Add(24 * time.Hour)) {
			stats.ExpiringSoon++
		}
	}
	return stats
}
