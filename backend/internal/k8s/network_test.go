package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

func ptr[T any](v T) *T { return &v }

func meta(namespace, name string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Namespace: namespace, Name: name}
}

// wantEqual compares two values and prints both as JSON when they differ.
func wantEqual(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		gotJSON, _ := json.MarshalIndent(got, "", "  ")
		wantJSON, _ := json.MarshalIndent(want, "", "  ")
		t.Errorf("got %s\nwant %s", gotJSON, wantJSON)
	}
}

func TestServiceToInfo(t *testing.T) {
	tests := []struct {
		name string
		svc  corev1.Service
		want ServiceInfo
	}{
		{
			name: "empty",
			want: ServiceInfo{Ports: []string{}, PortDetails: []ServicePortInfo{}},
		},
		{
			name: "load balancer",
			svc: corev1.Service{
				ObjectMeta: meta("shop", "web"),
				Spec: corev1.ServiceSpec{
					Type: corev1.ServiceTypeLoadBalancer, ClusterIP: "10.0.0.7",
					Selector: map[string]string{"app": "web"},
					Ports: []corev1.ServicePort{
						{Name: "https", Port: 443, NodePort: 31443, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromString("tls"), AppProtocol: ptr("https")},
						{Port: 80, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromInt32(8080)},
						{Port: 53, Protocol: corev1.ProtocolUDP},
					},
					ExternalIPs:           []string{"192.0.2.10"},
					SessionAffinity:       corev1.ServiceAffinityClientIP,
					IPFamilies:            []corev1.IPFamily{corev1.IPv4Protocol, corev1.IPv6Protocol},
					ExternalTrafficPolicy: corev1.ServiceExternalTrafficPolicyLocal,
				},
				Status: corev1.ServiceStatus{LoadBalancer: corev1.LoadBalancerStatus{Ingress: []corev1.LoadBalancerIngress{
					{IP: "203.0.113.5"}, {Hostname: "lb.example.com"}, {},
				}}},
			},
			want: ServiceInfo{
				Name: "web", Namespace: "shop", Type: "LoadBalancer", ClusterIP: "10.0.0.7",
				Ports: []string{"443:31443/TCP", "80/TCP", "53/UDP"},
				PortDetails: []ServicePortInfo{
					{Name: "https", Port: 443, NodePort: 31443, Protocol: "TCP", TargetPort: "tls", AppProtocol: "https"},
					{Port: 80, Protocol: "TCP", TargetPort: "8080"},
					{Port: 53, Protocol: "UDP", TargetPort: "53"},
				},
				Selector:          map[string]string{"app": "web"},
				ExternalIPs:       []string{"192.0.2.10"},
				ExternalAddresses: []string{"203.0.113.5", "lb.example.com"},
				SessionAffinity:   "ClientIP", IPFamilies: []string{"IPv4", "IPv6"}, ExternalTrafficPolicy: "Local",
			},
		},
		{
			name: "headless",
			svc:  corev1.Service{Spec: corev1.ServiceSpec{Type: corev1.ServiceTypeClusterIP, ClusterIP: "None"}},
			want: ServiceInfo{Type: "ClusterIP", ClusterIP: "None", Headless: true, Ports: []string{}, PortDetails: []ServicePortInfo{}},
		},
		{
			name: "external name",
			svc:  corev1.Service{Spec: corev1.ServiceSpec{Type: corev1.ServiceTypeExternalName, ExternalName: "db.example.com"}},
			want: ServiceInfo{Type: "ExternalName", ExternalName: "db.example.com", Ports: []string{}, PortDetails: []ServicePortInfo{}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := serviceToInfo(&tt.svc)
			got.Age = ""
			wantEqual(t, got, tt.want)
		})
	}
}

func testSlice(namespace, name, service string, endpoints ...discoveryv1.Endpoint) *discoveryv1.EndpointSlice {
	slice := &discoveryv1.EndpointSlice{ObjectMeta: meta(namespace, name), Endpoints: endpoints}
	if service != "" {
		slice.Labels = map[string]string{discoveryv1.LabelServiceName: service}
	}
	return slice
}

func podEndpoint(pod, address string, ready *bool) discoveryv1.Endpoint {
	endpoint := discoveryv1.Endpoint{Addresses: []string{address}, Conditions: discoveryv1.EndpointConditions{Ready: ready}}
	if pod != "" {
		endpoint.TargetRef = &corev1.ObjectReference{Kind: "Pod", Namespace: "shop", Name: pod}
	}
	return endpoint
}

func TestListServicesCountsEndpoints(t *testing.T) {
	clientset := fake.NewSimpleClientset(
		&corev1.Service{ObjectMeta: meta("shop", "web")},
		&corev1.Service{ObjectMeta: meta("shop", "manual")},
		&corev1.Service{ObjectMeta: meta("shop", "idle")},
		&corev1.Service{ObjectMeta: meta("other", "web")},
		&corev1.Service{ObjectMeta: meta("shop", "alias"), Spec: corev1.ServiceSpec{Type: corev1.ServiceTypeExternalName}},
		// One pod per IP family counts once; an unset condition means ready.
		testSlice("shop", "web-v4", "web", podEndpoint("a", "10.0.0.1", ptr(true)), podEndpoint("b", "10.0.0.2", nil), podEndpoint("c", "10.0.0.3", ptr(false))),
		testSlice("shop", "web-v6", "web", podEndpoint("a", "fd00::1", ptr(true)), podEndpoint("c", "fd00::3", ptr(false))),
		testSlice("shop", "manual-1", "manual", podEndpoint("", "192.0.2.1", nil), podEndpoint("", "192.0.2.2", nil)),
		testSlice("shop", "unowned", "", podEndpoint("z", "10.0.0.9", nil)),
	)

	list, err := ListServices(context.Background(), clientset, "")
	if err != nil {
		t.Fatal(err)
	}
	if !list.EndpointsAvailable {
		t.Error("EndpointsAvailable = false, want true")
	}
	got := map[string]*ServiceEndpoints{}
	for _, svc := range list.Services {
		got[svc.Namespace+"/"+svc.Name] = svc.Endpoints
	}
	wantEqual(t, got, map[string]*ServiceEndpoints{
		"shop/web":    {Ready: 2, NotReady: 1},
		"shop/manual": {Ready: 2},
		"shop/idle":   {},
		"other/web":   {},
		"shop/alias":  nil,
	})

	slices := 0
	for _, action := range clientset.Actions() {
		if action.Matches("list", "endpointslices") {
			slices++
		}
	}
	if slices != 1 {
		t.Errorf("listed endpoint slices %d times, want once for all services", slices)
	}
}

func TestListServicesWithoutAccessToEndpointSlices(t *testing.T) {
	clientset := fake.NewSimpleClientset(&corev1.Service{ObjectMeta: meta("shop", "web")})
	clientset.PrependReactor("list", "endpointslices", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Group: "discovery.k8s.io", Resource: "endpointslices"}, "", errors.New("no"))
	})

	list, err := ListServices(context.Background(), clientset, "shop")
	if err != nil {
		t.Fatalf("a forbidden optional lookup failed the list: %v", err)
	}
	if list.EndpointsAvailable || len(list.Services) != 1 || list.Services[0].Endpoints != nil {
		t.Errorf("got %+v, want one service without endpoint counts", list)
	}
	body, _ := json.Marshal(list.Services[0])
	if strings.Contains(string(body), "endpoints") {
		t.Errorf("unknown counts were serialised: %s", body)
	}
}

func TestListServicesReportsItsOwnFailure(t *testing.T) {
	clientset := fake.NewSimpleClientset()
	clientset.PrependReactor("list", "services", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(schema.GroupResource{Resource: "services"}, "", errors.New("no"))
	})
	if _, err := ListServices(context.Background(), clientset, "shop"); !apierrors.IsForbidden(err) {
		t.Errorf("err = %v, want the forbidden error unchanged", err)
	}
}

func TestIngressToInfo(t *testing.T) {
	serviceBackend := func(name string, port networkingv1.ServiceBackendPort) networkingv1.IngressBackend {
		return networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: name, Port: port}}
	}
	tests := []struct {
		name string
		ing  networkingv1.Ingress
		want IngressInfo
	}{
		{
			name: "empty",
			want: IngressInfo{Hosts: []string{}, Addresses: []string{}, Rules: []IngressRuleInfo{}, TLS: []IngressTLSInfo{}},
		},
		{
			name: "full",
			ing: networkingv1.Ingress{
				ObjectMeta: meta("shop", "web"),
				Spec: networkingv1.IngressSpec{
					IngressClassName: ptr("nginx"),
					DefaultBackend:   ptr(serviceBackend("fallback", networkingv1.ServiceBackendPort{Number: 80})),
					TLS: []networkingv1.IngressTLS{
						{Hosts: []string{"shop.example.com"}, SecretName: "shop-cert"},
						{},
					},
					Rules: []networkingv1.IngressRule{
						{Host: "shop.example.com", IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{Paths: []networkingv1.HTTPIngressPath{
							{Path: "/api", PathType: ptr(networkingv1.PathTypePrefix), Backend: serviceBackend("api", networkingv1.ServiceBackendPort{Name: "http"})},
							{Backend: networkingv1.IngressBackend{Resource: &corev1.TypedLocalObjectReference{APIGroup: ptr("k8s.example.com"), Kind: "StorageBucket", Name: "assets"}}},
							{Path: "/none"},
						}}}},
						{},
					},
				},
				Status: networkingv1.IngressStatus{LoadBalancer: networkingv1.IngressLoadBalancerStatus{Ingress: []networkingv1.IngressLoadBalancerIngress{
					{Hostname: "lb.example.com"}, {IP: "203.0.113.5"},
				}}},
			},
			want: IngressInfo{
				Name: "web", Namespace: "shop", Class: "nginx",
				Hosts:     []string{"shop.example.com"},
				Address:   "lb.example.com",
				Addresses: []string{"lb.example.com", "203.0.113.5"},
				Rules: []IngressRuleInfo{
					{Host: "shop.example.com", Paths: []IngressPathInfo{
						{Path: "/api", PathType: "Prefix", Backend: IngressBackendRef{Service: &IngressServiceBackend{Name: "api", Port: "http"}}},
						{Backend: IngressBackendRef{Resource: &IngressResourceBackend{APIGroup: "k8s.example.com", Kind: "StorageBucket", Name: "assets"}}},
						{Path: "/none"},
					}},
					{Paths: []IngressPathInfo{}},
				},
				TLS: []IngressTLSInfo{
					{Hosts: []string{"shop.example.com"}, SecretName: "shop-cert"},
					{Hosts: []string{}},
				},
				DefaultBackend: &IngressBackendRef{Service: &IngressServiceBackend{Name: "fallback", Port: "80"}},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ingressToInfo(&tt.ing)
			got.Age = ""
			wantEqual(t, got, tt.want)
		})
	}
}

func TestNetworkPolicyToInfo(t *testing.T) {
	tests := []struct {
		name string
		spec networkingv1.NetworkPolicySpec
		want NetworkPolicyInfo
	}{
		{
			name: "empty",
			want: NetworkPolicyInfo{PodSelector: "(all pods)", PolicyTypes: []string{}, IngressRules: []NetworkPolicyRuleInfo{}, EgressRules: []NetworkPolicyRuleInfo{}},
		},
		{
			name: "deny all",
			spec: networkingv1.NetworkPolicySpec{PolicyTypes: []networkingv1.PolicyType{"Ingress", "Egress"}},
			want: NetworkPolicyInfo{PodSelector: "(all pods)", PolicyTypes: []string{"Ingress", "Egress"}, IngressRules: []NetworkPolicyRuleInfo{}, EgressRules: []NetworkPolicyRuleInfo{}},
		},
		{
			name: "rules",
			spec: networkingv1.NetworkPolicySpec{
				PodSelector: metav1.LabelSelector{
					MatchLabels:      map[string]string{"tier": "api", "app": "web"},
					MatchExpressions: []metav1.LabelSelectorRequirement{{Key: "env", Operator: metav1.LabelSelectorOpIn, Values: []string{"prod"}}},
				},
				PolicyTypes: []networkingv1.PolicyType{"Ingress", "Egress"},
				// A rule without peers and ports allows everything; it is not "no rule".
				Ingress: []networkingv1.NetworkPolicyIngressRule{{}},
				Egress: []networkingv1.NetworkPolicyEgressRule{{
					To: []networkingv1.NetworkPolicyPeer{
						{PodSelector: &metav1.LabelSelector{}},
						{NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"team": "a"}}},
						{IPBlock: &networkingv1.IPBlock{CIDR: "10.0.0.0/8", Except: []string{"10.1.0.0/16"}}},
					},
					Ports: []networkingv1.NetworkPolicyPort{
						{Port: ptr(intstr.FromInt32(53)), Protocol: ptr(corev1.ProtocolUDP)},
						{Port: ptr(intstr.FromInt32(8000)), EndPort: ptr(int32(8100))},
						{Port: ptr(intstr.FromString("metrics"))},
						{},
					},
				}},
			},
			want: NetworkPolicyInfo{
				PodSelector: "app=web, tier=api",
				PodSelectorDetail: LabelSelectorInfo{
					MatchLabels:      map[string]string{"tier": "api", "app": "web"},
					MatchExpressions: []LabelSelectorRequirement{{Key: "env", Operator: "In", Values: []string{"prod"}}},
				},
				PolicyTypes:  []string{"Ingress", "Egress"},
				IngressRules: []NetworkPolicyRuleInfo{{Peers: []NetworkPolicyPeerInfo{}, Ports: []NetworkPolicyPortInfo{}}},
				EgressRules: []NetworkPolicyRuleInfo{{
					Peers: []NetworkPolicyPeerInfo{
						{PodSelector: &LabelSelectorInfo{}},
						{NamespaceSelector: &LabelSelectorInfo{MatchLabels: map[string]string{"team": "a"}}},
						{IPBlock: &IPBlockInfo{CIDR: "10.0.0.0/8", Except: []string{"10.1.0.0/16"}}},
					},
					Ports: []NetworkPolicyPortInfo{
						{Protocol: "UDP", Port: "53"},
						{Protocol: "TCP", Port: "8000", EndPort: 8100},
						{Protocol: "TCP", Port: "metrics"},
						{Protocol: "TCP"},
					},
				}},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := networkPolicyToInfo(&networkingv1.NetworkPolicy{Spec: tt.spec})
			got.Age = ""
			wantEqual(t, got, tt.want)
		})
	}
}

// An empty selector matches everything and an absent one does not apply, so
// the difference has to survive serialisation.
func TestNetworkPolicyPeerKeepsEmptySelectors(t *testing.T) {
	rule := networkPolicyRule([]networkingv1.NetworkPolicyPeer{{NamespaceSelector: &metav1.LabelSelector{}}}, nil)
	body, err := json.Marshal(rule)
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"peers":[{"namespaceSelector":{}}],"ports":[]}`; string(body) != want {
		t.Errorf("got %s, want %s", body, want)
	}
}
