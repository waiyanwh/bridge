package k8s

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"

	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
)

// LabelSelectorInfo is a label selector as Kubernetes defines it: every label
// and every expression has to match. With neither, it matches everything.
type LabelSelectorInfo struct {
	MatchLabels      map[string]string          `json:"matchLabels,omitempty"`
	MatchExpressions []LabelSelectorRequirement `json:"matchExpressions,omitempty"`
}

// ServiceInfo represents a Service
type ServiceInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Type      string `json:"type"`
	ClusterIP string `json:"clusterIP"`
	// Ports holds one text per port, "80/TCP" or "80:31080/TCP" with a node port.
	Ports []string `json:"ports"`
	Age   string   `json:"age"`

	// PortDetails holds the same ports as Ports, in the same order.
	PortDetails []ServicePortInfo `json:"portDetails"`
	// Selector is absent for a service that selects no pods itself.
	Selector    map[string]string `json:"selector,omitempty"`
	ExternalIPs []string          `json:"externalIPs,omitempty"`
	// ExternalAddresses are the IPs and host names a load balancer published.
	ExternalAddresses     []string `json:"externalAddresses,omitempty"`
	ExternalName          string   `json:"externalName,omitempty"`
	SessionAffinity       string   `json:"sessionAffinity,omitempty"`
	IPFamilies            []string `json:"ipFamilies,omitempty"`
	ExternalTrafficPolicy string   `json:"externalTrafficPolicy,omitempty"`
	Headless              bool     `json:"headless"`
	// Endpoints is absent when the counts are unknown (see
	// ServiceList.EndpointsAvailable) and for ExternalName services, which have
	// no endpoints. It is never zero in place of unknown.
	Endpoints *ServiceEndpoints `json:"endpoints,omitempty"`
}

// ServicePortInfo is one port of a Service.
type ServicePortInfo struct {
	Name string `json:"name,omitempty"`
	Port int32  `json:"port"`
	// TargetPort is a port number or the name of a container port.
	TargetPort  string `json:"targetPort"`
	NodePort    int32  `json:"nodePort,omitempty"`
	Protocol    string `json:"protocol"`
	AppProtocol string `json:"appProtocol,omitempty"`
}

// ServiceEndpoints counts what a Service sends traffic to.
type ServiceEndpoints struct {
	Ready    int `json:"ready"`
	NotReady int `json:"notReady"`
}

// ServiceList is the result of ListServices.
type ServiceList struct {
	Services []ServiceInfo
	// EndpointsAvailable is false when the endpoint slices could not be listed,
	// for example because the user may not. No service has Endpoints then.
	EndpointsAvailable bool
}

// ListServices lists the services of a namespace ("" for all) with the
// readiness of their endpoints. The endpoints come from a single additional
// list request; when that one fails the services are returned without them.
func ListServices(ctx context.Context, clientset kubernetes.Interface, namespace string) (*ServiceList, error) {
	services, err := clientset.CoreV1().Services(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	var endpoints map[types.NamespacedName]ServiceEndpoints
	slices, err := clientset.DiscoveryV1().EndpointSlices(namespace).List(ctx, metav1.ListOptions{})
	available := err == nil
	if available {
		endpoints = countEndpoints(slices.Items)
	} else if ctx.Err() != nil {
		return nil, err
	}

	result := &ServiceList{
		Services:           make([]ServiceInfo, 0, len(services.Items)),
		EndpointsAvailable: available,
	}
	for i := range services.Items {
		svc := &services.Items[i]
		info := serviceToInfo(svc)
		if available && svc.Spec.Type != corev1.ServiceTypeExternalName {
			// A service without slices has no endpoints: zero is a real count here.
			counts := endpoints[types.NamespacedName{Namespace: svc.Namespace, Name: svc.Name}]
			info.Endpoints = &counts
		}
		result.Services = append(result.Services, info)
	}
	return result, nil
}

func serviceToInfo(svc *corev1.Service) ServiceInfo {
	ports := make([]string, 0, len(svc.Spec.Ports))
	details := make([]ServicePortInfo, 0, len(svc.Spec.Ports))
	for _, port := range svc.Spec.Ports {
		if port.NodePort != 0 {
			ports = append(ports, fmt.Sprintf("%d:%d/%s", port.Port, port.NodePort, port.Protocol))
		} else {
			ports = append(ports, fmt.Sprintf("%d/%s", port.Port, port.Protocol))
		}

		// Kubernetes uses the port itself when no target port is set.
		targetPort := port.TargetPort.String()
		if port.TargetPort == (intstr.IntOrString{}) {
			targetPort = strconv.Itoa(int(port.Port))
		}
		details = append(details, ServicePortInfo{
			Name:        port.Name,
			Port:        port.Port,
			TargetPort:  targetPort,
			NodePort:    port.NodePort,
			Protocol:    string(port.Protocol),
			AppProtocol: deref(port.AppProtocol),
		})
	}

	var families []string
	for _, family := range svc.Spec.IPFamilies {
		families = append(families, string(family))
	}

	var addresses []string
	for _, lb := range svc.Status.LoadBalancer.Ingress {
		addresses = appendAddress(addresses, lb.IP, lb.Hostname)
	}

	return ServiceInfo{
		Name:                  svc.Name,
		Namespace:             svc.Namespace,
		Type:                  string(svc.Spec.Type),
		ClusterIP:             svc.Spec.ClusterIP,
		Ports:                 ports,
		Age:                   formatAge(svc.CreationTimestamp.Time),
		PortDetails:           details,
		Selector:              svc.Spec.Selector,
		ExternalIPs:           svc.Spec.ExternalIPs,
		ExternalAddresses:     addresses,
		ExternalName:          svc.Spec.ExternalName,
		SessionAffinity:       string(svc.Spec.SessionAffinity),
		IPFamilies:            families,
		ExternalTrafficPolicy: string(svc.Spec.ExternalTrafficPolicy),
		Headless:              svc.Spec.ClusterIP == corev1.ClusterIPNone,
	}
}

// countEndpoints counts the endpoints of each service. An endpoint can be in
// several slices (one per IP family, or two while slices are rebalanced); it
// counts once, and as ready when any of them says so.
func countEndpoints(slices []discoveryv1.EndpointSlice) map[types.NamespacedName]ServiceEndpoints {
	readiness := make(map[types.NamespacedName]map[string]bool)
	for _, slice := range slices {
		name := slice.Labels[discoveryv1.LabelServiceName]
		if name == "" {
			continue
		}
		service := types.NamespacedName{Namespace: slice.Namespace, Name: name}
		if readiness[service] == nil {
			readiness[service] = make(map[string]bool)
		}
		for _, endpoint := range slice.Endpoints {
			key := endpointKey(endpoint)
			// The API defines an unset condition as ready.
			ready := endpoint.Conditions.Ready == nil || *endpoint.Conditions.Ready
			readiness[service][key] = readiness[service][key] || ready
		}
	}

	counts := make(map[types.NamespacedName]ServiceEndpoints, len(readiness))
	for service, endpoints := range readiness {
		var count ServiceEndpoints
		for _, ready := range endpoints {
			if ready {
				count.Ready++
			} else {
				count.NotReady++
			}
		}
		counts[service] = count
	}
	return counts
}

// endpointKey identifies what an endpoint stands for: the object behind it
// when it names one, its addresses otherwise.
func endpointKey(endpoint discoveryv1.Endpoint) string {
	if ref := endpoint.TargetRef; ref != nil && ref.Name != "" {
		return strings.Join([]string{"ref", ref.Kind, ref.Namespace, ref.Name}, "/")
	}
	return "addr/" + strings.Join(endpoint.Addresses, ",")
}

// IngressInfo represents an Ingress
type IngressInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	// Hosts holds the hosts of the rules that name one.
	Hosts []string `json:"hosts"`
	// Address is the first of Addresses.
	Address string `json:"address"`
	Class   string `json:"class"`
	Age     string `json:"age"`

	// Addresses are all IPs and host names the controller published.
	Addresses []string          `json:"addresses"`
	Rules     []IngressRuleInfo `json:"rules"`
	TLS       []IngressTLSInfo  `json:"tls"`
	// DefaultBackend answers requests no rule matches.
	DefaultBackend *IngressBackendRef `json:"defaultBackend,omitempty"`
}

// IngressRuleInfo is one rule of an Ingress. An empty host matches every host.
type IngressRuleInfo struct {
	Host  string            `json:"host"`
	Paths []IngressPathInfo `json:"paths"`
}

// IngressPathInfo routes one path of a rule to a backend.
type IngressPathInfo struct {
	Path     string            `json:"path"`
	PathType string            `json:"pathType,omitempty"`
	Backend  IngressBackendRef `json:"backend"`
}

// IngressBackendRef is where requests are sent: a service or, for controllers
// that support it, another resource in the namespace.
type IngressBackendRef struct {
	Service  *IngressServiceBackend  `json:"service,omitempty"`
	Resource *IngressResourceBackend `json:"resource,omitempty"`
}

// IngressServiceBackend is a service and the number or name of its port.
type IngressServiceBackend struct {
	Name string `json:"name"`
	Port string `json:"port"`
}

// IngressResourceBackend refers to an object other than a Service.
type IngressResourceBackend struct {
	APIGroup string `json:"apiGroup,omitempty"`
	Kind     string `json:"kind"`
	Name     string `json:"name"`
}

// IngressTLSInfo names the secret that holds a certificate. The secret itself
// is never read.
type IngressTLSInfo struct {
	Hosts      []string `json:"hosts"`
	SecretName string   `json:"secretName"`
}

// ListIngresses lists the ingresses of a namespace, or of all with "".
func ListIngresses(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]IngressInfo, error) {
	list, err := clientset.NetworkingV1().Ingresses(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	result := make([]IngressInfo, 0, len(list.Items))
	for i := range list.Items {
		result = append(result, ingressToInfo(&list.Items[i]))
	}
	return result, nil
}

func ingressToInfo(ing *networkingv1.Ingress) IngressInfo {
	hosts := make([]string, 0, len(ing.Spec.Rules))
	rules := make([]IngressRuleInfo, 0, len(ing.Spec.Rules))
	for _, rule := range ing.Spec.Rules {
		if rule.Host != "" {
			hosts = append(hosts, rule.Host)
		}
		info := IngressRuleInfo{Host: rule.Host, Paths: []IngressPathInfo{}}
		if rule.HTTP != nil {
			for _, path := range rule.HTTP.Paths {
				info.Paths = append(info.Paths, IngressPathInfo{
					Path:     path.Path,
					PathType: string(deref(path.PathType)),
					Backend:  ingressBackend(&path.Backend),
				})
			}
		}
		rules = append(rules, info)
	}

	tls := make([]IngressTLSInfo, 0, len(ing.Spec.TLS))
	for _, entry := range ing.Spec.TLS {
		tls = append(tls, IngressTLSInfo{
			Hosts:      append([]string{}, entry.Hosts...),
			SecretName: entry.SecretName,
		})
	}

	addresses := []string{}
	for _, lb := range ing.Status.LoadBalancer.Ingress {
		addresses = appendAddress(addresses, lb.IP, lb.Hostname)
	}
	// The first entry's address, as before addresses were sent in full: empty
	// when that entry has none, even if a later one does.
	address := ""
	if len(ing.Status.LoadBalancer.Ingress) > 0 {
		first := ing.Status.LoadBalancer.Ingress[0]
		address = first.IP
		if address == "" {
			address = first.Hostname
		}
	}

	info := IngressInfo{
		Name:      ing.Name,
		Namespace: ing.Namespace,
		Hosts:     hosts,
		Address:   address,
		Class:     deref(ing.Spec.IngressClassName),
		Age:       formatAge(ing.CreationTimestamp.Time),
		Addresses: addresses,
		Rules:     rules,
		TLS:       tls,
	}
	if ing.Spec.DefaultBackend != nil {
		backend := ingressBackend(ing.Spec.DefaultBackend)
		info.DefaultBackend = &backend
	}
	return info
}

func ingressBackend(backend *networkingv1.IngressBackend) IngressBackendRef {
	var ref IngressBackendRef
	if backend.Service != nil {
		port := backend.Service.Port.Name
		if port == "" && backend.Service.Port.Number != 0 {
			port = strconv.Itoa(int(backend.Service.Port.Number))
		}
		ref.Service = &IngressServiceBackend{Name: backend.Service.Name, Port: port}
	}
	if backend.Resource != nil {
		ref.Resource = &IngressResourceBackend{
			APIGroup: deref(backend.Resource.APIGroup),
			Kind:     backend.Resource.Kind,
			Name:     backend.Resource.Name,
		}
	}
	return ref
}

// NetworkPolicyInfo represents a NetworkPolicy
type NetworkPolicyInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	// PodSelector is the label part of the selector as text. It leaves out match
	// expressions; PodSelectorDetail has the whole selector.
	PodSelector string   `json:"podSelector"`
	PolicyTypes []string `json:"policyTypes"`
	Age         string   `json:"age"`

	// PodSelectorDetail without labels and expressions selects every pod in the
	// namespace.
	PodSelectorDetail LabelSelectorInfo `json:"podSelectorDetail"`
	// IngressRules and EgressRules say what is allowed. An empty list denies
	// everything in that direction, provided PolicyTypes names the direction;
	// otherwise the policy does not concern it.
	IngressRules []NetworkPolicyRuleInfo `json:"ingressRules"`
	EgressRules  []NetworkPolicyRuleInfo `json:"egressRules"`
}

// NetworkPolicyRuleInfo allows traffic with any of the peers on any of the
// ports. No peers means any peer, no ports means any port.
type NetworkPolicyRuleInfo struct {
	Peers []NetworkPolicyPeerInfo `json:"peers"`
	Ports []NetworkPolicyPortInfo `json:"ports"`
}

// NetworkPolicyPeerInfo is either an IP block or a set of pods. Without a
// namespace selector the pods are those of the policy's own namespace; without
// a pod selector they are all pods of the selected namespaces. A selector that
// is present but empty matches everything, so absent and empty differ.
type NetworkPolicyPeerInfo struct {
	PodSelector       *LabelSelectorInfo `json:"podSelector,omitempty"`
	NamespaceSelector *LabelSelectorInfo `json:"namespaceSelector,omitempty"`
	IPBlock           *IPBlockInfo       `json:"ipBlock,omitempty"`
}

// IPBlockInfo is an address range with the ranges cut out of it.
type IPBlockInfo struct {
	CIDR   string   `json:"cidr"`
	Except []string `json:"except,omitempty"`
}

// NetworkPolicyPortInfo is a port, or a range up to EndPort.
type NetworkPolicyPortInfo struct {
	Protocol string `json:"protocol"`
	// Port is a number or the name of a container port; absent for every port.
	Port    string `json:"port,omitempty"`
	EndPort int32  `json:"endPort,omitempty"`
}

// ListNetworkPolicies lists the network policies of a namespace, or of all with "".
func ListNetworkPolicies(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]NetworkPolicyInfo, error) {
	list, err := clientset.NetworkingV1().NetworkPolicies(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	result := make([]NetworkPolicyInfo, 0, len(list.Items))
	for i := range list.Items {
		result = append(result, networkPolicyToInfo(&list.Items[i]))
	}
	return result, nil
}

func networkPolicyToInfo(np *networkingv1.NetworkPolicy) NetworkPolicyInfo {
	policyTypes := make([]string, 0, len(np.Spec.PolicyTypes))
	for _, policyType := range np.Spec.PolicyTypes {
		policyTypes = append(policyTypes, string(policyType))
	}

	ingress := make([]NetworkPolicyRuleInfo, 0, len(np.Spec.Ingress))
	for _, rule := range np.Spec.Ingress {
		ingress = append(ingress, networkPolicyRule(rule.From, rule.Ports))
	}
	egress := make([]NetworkPolicyRuleInfo, 0, len(np.Spec.Egress))
	for _, rule := range np.Spec.Egress {
		egress = append(egress, networkPolicyRule(rule.To, rule.Ports))
	}

	return NetworkPolicyInfo{
		Name:              np.Name,
		Namespace:         np.Namespace,
		PodSelector:       podSelectorText(np.Spec.PodSelector.MatchLabels),
		PolicyTypes:       policyTypes,
		Age:               formatAge(np.CreationTimestamp.Time),
		PodSelectorDetail: *labelSelectorInfo(&np.Spec.PodSelector),
		IngressRules:      ingress,
		EgressRules:       egress,
	}
}

func podSelectorText(labels map[string]string) string {
	if len(labels) == 0 {
		return "(all pods)"
	}
	parts := make([]string, 0, len(labels))
	for key, value := range labels {
		parts = append(parts, fmt.Sprintf("%s=%s", key, value))
	}
	sort.Strings(parts)
	return strings.Join(parts, ", ")
}

func networkPolicyRule(peers []networkingv1.NetworkPolicyPeer, ports []networkingv1.NetworkPolicyPort) NetworkPolicyRuleInfo {
	rule := NetworkPolicyRuleInfo{
		Peers: make([]NetworkPolicyPeerInfo, 0, len(peers)),
		Ports: make([]NetworkPolicyPortInfo, 0, len(ports)),
	}
	for _, peer := range peers {
		info := NetworkPolicyPeerInfo{
			PodSelector:       labelSelectorInfo(peer.PodSelector),
			NamespaceSelector: labelSelectorInfo(peer.NamespaceSelector),
		}
		if peer.IPBlock != nil {
			info.IPBlock = &IPBlockInfo{CIDR: peer.IPBlock.CIDR, Except: peer.IPBlock.Except}
		}
		rule.Peers = append(rule.Peers, info)
	}
	for _, port := range ports {
		info := NetworkPolicyPortInfo{Protocol: string(corev1.ProtocolTCP), EndPort: deref(port.EndPort)}
		if port.Protocol != nil {
			info.Protocol = string(*port.Protocol)
		}
		if port.Port != nil {
			info.Port = port.Port.String()
		}
		rule.Ports = append(rule.Ports, info)
	}
	return rule
}

// labelSelectorInfo keeps nil apart from an empty selector: the API gives them
// different meanings.
func labelSelectorInfo(selector *metav1.LabelSelector) *LabelSelectorInfo {
	if selector == nil {
		return nil
	}
	info := &LabelSelectorInfo{MatchLabels: selector.MatchLabels}
	for _, expression := range selector.MatchExpressions {
		info.MatchExpressions = append(info.MatchExpressions, LabelSelectorRequirement{
			Key:      expression.Key,
			Operator: string(expression.Operator),
			Values:   expression.Values,
		})
	}
	return info
}

func appendAddress(addresses []string, ip, hostname string) []string {
	if ip != "" {
		addresses = append(addresses, ip)
	}
	if hostname != "" {
		addresses = append(addresses, hostname)
	}
	return addresses
}

// deref returns what p points to, or the zero value when it is nil.
func deref[T any](p *T) T {
	if p == nil {
		var zero T
		return zero
	}
	return *p
}
