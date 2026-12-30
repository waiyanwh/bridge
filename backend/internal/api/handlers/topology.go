package handlers

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/waiyan/bridge/internal/k8s"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// TopologyHandler handles topology-related API requests
type TopologyHandler struct {
	k8sService *k8s.Service
}

// NewTopologyHandler creates a new TopologyHandler
func NewTopologyHandler(k8sService *k8s.Service) *TopologyHandler {
	return &TopologyHandler{
		k8sService: k8sService,
	}
}

// TopologyNode represents a node in the topology graph
type TopologyNode struct {
	ID       string                 `json:"id"`
	Type     string                 `json:"type"`
	Position Position               `json:"position"`
	Data     map[string]interface{} `json:"data"`
}

// Position represents x,y coordinates
type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// TopologyEdge represents an edge connecting two nodes
type TopologyEdge struct {
	ID       string `json:"id"`
	Source   string `json:"source"`
	Target   string `json:"target"`
	Type     string `json:"type,omitempty"`
	Animated bool   `json:"animated,omitempty"`
}

// TopologyResponse represents the full topology graph. Nodes and edges are in
// a fixed order: the same resources always give the same response.
//
// A kind named in Unavailable has no nodes because it could not be listed, and
// what depends on it is unknown: an ingress may route to a service that exists.
type TopologyResponse struct {
	Nodes []TopologyNode `json:"nodes"`
	Edges []TopologyEdge `json:"edges"`

	k8s.Availability
}

// GetTopology handles GET /api/v1/bridge/topology
func (h *TopologyHandler) GetTopology(c *gin.Context) {
	namespace := c.Query("namespace")
	if namespace == "" {
		namespace = "default"
	}

	ctx := c.Request.Context()
	clientset, err := h.k8sService.GetClientset(ctx)
	if err != nil {
		respondK8sError(c, CodeClientNotReady, err)
		return
	}

	resources, err := k8s.ListTopologyResources(ctx, clientset, namespace)
	if err != nil {
		respondK8sError(c, "KUBERNETES_ERROR", err)
		return
	}

	c.JSON(http.StatusOK, buildTopology(resources))
}

// buildTopology turns the resources of a namespace into the graph: ingresses,
// services, deployments and pods, each kind sorted by name, and the edges
// between them.
func buildTopology(resources *k8s.TopologyResources) TopologyResponse {
	nodes := []TopologyNode{}
	edges := []TopologyEdge{}

	for _, ing := range resources.Ingresses {
		nodeID := fmt.Sprintf("ingress-%s", ing.Name)
		nodes = append(nodes, TopologyNode{
			ID:       nodeID,
			Type:     "ingress",
			Position: Position{X: 0, Y: 0}, // Layout will be computed on frontend
			Data: map[string]interface{}{
				"label":     ing.Name,
				"name":      ing.Name,
				"kind":      "Ingress",
				"namespace": ing.Namespace,
				"hosts":     getIngressHosts(&ing),
				"class":     getIngressClass(&ing),
				"address":   getIngressAddress(&ing),
				"age":       getAge(ing.CreationTimestamp),
			},
		})

		// Build edges from Ingress to Services
		for _, rule := range ing.Spec.Rules {
			if rule.HTTP == nil {
				continue
			}
			for _, path := range rule.HTTP.Paths {
				if path.Backend.Service != nil {
					serviceName := path.Backend.Service.Name
					edges = append(edges, TopologyEdge{
						ID:     fmt.Sprintf("%s-to-svc-%s", nodeID, serviceName),
						Source: nodeID,
						Target: fmt.Sprintf("service-%s", serviceName),
						Type:   "smoothstep",
					})
				}
			}
		}
	}

	for _, svc := range resources.Services {
		nodeID := fmt.Sprintf("service-%s", svc.Name)
		nodes = append(nodes, TopologyNode{
			ID:       nodeID,
			Type:     "service",
			Position: Position{X: 0, Y: 0},
			Data: map[string]interface{}{
				"label":      svc.Name,
				"name":       svc.Name,
				"kind":       "Service",
				"namespace":  svc.Namespace,
				"type":       string(svc.Spec.Type),
				"clusterIP":  svc.Spec.ClusterIP,
				"ports":      getServicePorts(&svc),
				"externalIP": getServiceExternalIP(&svc),
				"selector":   svc.Spec.Selector,
				"age":        getAge(svc.CreationTimestamp),
			},
		})

		// Build edges: Service -> Pods (via selector matching)
		for _, pod := range resources.Pods {
			if matchLabels(svc.Spec.Selector, pod.Labels) {
				edges = append(edges, TopologyEdge{
					ID:       fmt.Sprintf("svc-%s-to-pod-%s", svc.Name, pod.Name),
					Source:   nodeID,
					Target:   fmt.Sprintf("pod-%s", pod.Name),
					Type:     "smoothstep",
					Animated: true,
				})
			}
		}
	}

	for _, dep := range resources.Deployments {
		// Both are pointers in the API types; never assume they are set.
		desired := int32(0)
		if dep.Spec.Replicas != nil {
			desired = *dep.Spec.Replicas
		}
		var selector map[string]string
		if dep.Spec.Selector != nil {
			selector = dep.Spec.Selector.MatchLabels
		}

		nodes = append(nodes, TopologyNode{
			ID:       fmt.Sprintf("deployment-%s", dep.Name),
			Type:     "deployment",
			Position: Position{X: 0, Y: 0},
			Data: map[string]interface{}{
				"label":        dep.Name,
				"name":         dep.Name,
				"kind":         "Deployment",
				"namespace":    dep.Namespace,
				"replicas":     dep.Status.Replicas,
				"ready":        dep.Status.ReadyReplicas, // kept for graph compat
				"readyCount":   dep.Status.ReadyReplicas,
				"desiredCount": desired,
				"images":       getDeploymentImages(&dep),
				"selector":     selector,
				"age":          getAge(dep.CreationTimestamp),
			},
		})
	}

	// A pod is owned by a ReplicaSet, and that by the Deployment.
	deploymentOf := make(map[string]string, len(resources.ReplicaSets))
	for _, rs := range resources.ReplicaSets {
		for _, owner := range rs.OwnerReferences {
			if owner.Kind == "Deployment" {
				deploymentOf[rs.Name] = owner.Name
			}
		}
	}

	for _, pod := range resources.Pods {
		nodeID := fmt.Sprintf("pod-%s", pod.Name)

		status := string(pod.Status.Phase)
		for _, cs := range pod.Status.ContainerStatuses {
			if cs.State.Waiting != nil {
				status = cs.State.Waiting.Reason
				break
			}
		}

		nodes = append(nodes, TopologyNode{
			ID:       nodeID,
			Type:     "pod",
			Position: Position{X: 0, Y: 0},
			Data: map[string]interface{}{
				"label":     pod.Name,
				"name":      pod.Name,
				"kind":      "Pod",
				"namespace": pod.Namespace,
				"status":    status,
				"ip":        pod.Status.PodIP,
			},
		})

		// Build edges: Deployment -> Pods (via OwnerReference)
		for _, owner := range pod.OwnerReferences {
			if owner.Kind != "ReplicaSet" {
				continue
			}
			if deployment, ok := deploymentOf[owner.Name]; ok {
				edges = append(edges, TopologyEdge{
					ID:     fmt.Sprintf("dep-%s-to-pod-%s", deployment, pod.Name),
					Source: fmt.Sprintf("deployment-%s", deployment),
					Target: nodeID,
					Type:   "smoothstep",
				})
			}
		}
	}

	kindOrder := map[string]int{"ingress": 0, "service": 1, "deployment": 2, "pod": 3}
	slices.SortStableFunc(nodes, func(a, b TopologyNode) int {
		return cmp.Or(cmp.Compare(kindOrder[a.Type], kindOrder[b.Type]), strings.Compare(a.ID, b.ID))
	})
	slices.SortStableFunc(edges, func(a, b TopologyEdge) int {
		return cmp.Or(strings.Compare(a.Source, b.Source), strings.Compare(a.Target, b.Target))
	})

	return TopologyResponse{Nodes: nodes, Edges: edges, Availability: resources.Availability}
}

// matchLabels checks if all selector labels match pod labels
func matchLabels(selector, labels map[string]string) bool {
	if len(selector) == 0 {
		return false
	}
	for key, value := range selector {
		if labels[key] != value {
			return false
		}
	}
	return true
}

// getIngressHosts extracts hosts from ingress rules
func getIngressHosts(ing *networkingv1.Ingress) []string {
	hosts := []string{}
	for _, rule := range ing.Spec.Rules {
		if rule.Host != "" {
			hosts = append(hosts, rule.Host)
		}
	}
	return hosts
}

// getIngressClass extracts ingress class name
func getIngressClass(ing *networkingv1.Ingress) string {
	if ing.Spec.IngressClassName != nil {
		return *ing.Spec.IngressClassName
	}
	return ""
}

// getIngressAddress extracts load balancer address
func getIngressAddress(ing *networkingv1.Ingress) string {
	if len(ing.Status.LoadBalancer.Ingress) > 0 {
		if ing.Status.LoadBalancer.Ingress[0].Hostname != "" {
			return ing.Status.LoadBalancer.Ingress[0].Hostname
		}
		return ing.Status.LoadBalancer.Ingress[0].IP
	}
	return ""
}

// getServiceExternalIP extracts external IP
func getServiceExternalIP(svc *corev1.Service) string {
	if len(svc.Status.LoadBalancer.Ingress) > 0 {
		if svc.Status.LoadBalancer.Ingress[0].Hostname != "" {
			return svc.Status.LoadBalancer.Ingress[0].Hostname
		}
		return svc.Status.LoadBalancer.Ingress[0].IP
	}
	return ""
}

// getDeploymentImages extracts container images
func getDeploymentImages(dep *appsv1.Deployment) []string {
	images := []string{}
	for _, container := range dep.Spec.Template.Spec.Containers {
		images = append(images, container.Image)
	}
	return images
}

// getServicePorts extracts port info from service
func getServicePorts(svc *corev1.Service) []string {
	ports := []string{}
	for _, p := range svc.Spec.Ports {
		ports = append(ports, fmt.Sprintf("%d/%s", p.Port, p.Protocol))
	}
	return ports
}

// getAge calculates resource age
func getAge(timestamp metav1.Time) string {
	duration := time.Since(timestamp.Time)
	if duration.Hours() > 24 {
		return fmt.Sprintf("%dd", int(duration.Hours()/24))
	}
	if duration.Hours() > 1 {
		return fmt.Sprintf("%dh", int(duration.Hours()))
	}
	if duration.Minutes() > 1 {
		return fmt.Sprintf("%dm", int(duration.Minutes()))
	}
	return fmt.Sprintf("%ds", int(duration.Seconds()))
}
