package tunnel

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/waiyan/bridge/internal/k8s"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
)

var (
	// ErrInvalidRequest marks a tunnel request that can never work as given.
	ErrInvalidRequest = errors.New("invalid tunnel request")

	// ErrPortInUse reports that the requested local port is taken: by another
	// tunnel, by Bridge itself or by another program on this machine.
	ErrPortInUse = errors.New("local port already in use")

	// ErrClosed is returned for tunnels requested after the manager was closed.
	ErrClosed = errors.New("tunnel manager is closed")
)

const (
	// firstAutoPort is where the search for a free local port starts.
	firstAutoPort = 9000
	maxPort       = 65535

	// portProbeTimeout bounds the connection attempt that looks for a program
	// listening on a port. On loopback the answer is immediate.
	portProbeTimeout = 250 * time.Millisecond
)

// ClientProvider gives the manager the cluster connection for a new tunnel.
// *k8s.Service implements it.
type ClientProvider interface {
	ActiveClient(ctx context.Context) (k8s.ActiveClient, error)
}

// TunnelStatus represents the status of a tunnel
type TunnelStatus string

const (
	TunnelStatusActive TunnelStatus = "Active"
	TunnelStatusDead   TunnelStatus = "Dead"
)

// Tunnel represents an active port forward
type Tunnel struct {
	ID           string       `json:"id"`
	Context      string       `json:"context"` // kube context the tunnel was opened against
	Namespace    string       `json:"namespace"`
	ResourceType string       `json:"resourceType"` // "pod" or "service"
	ResourceName string       `json:"resourceName"`
	PodName      string       `json:"podName"` // actual pod being forwarded (for services)
	TargetPort   int          `json:"targetPort"`
	LocalPort    int          `json:"localPort"`
	Status       TunnelStatus `json:"status"`
	CreatedAt    time.Time    `json:"createdAt"`
	ErrorMsg     string       `json:"errorMsg,omitempty"`

	// Internal fields (not serialized)

	// podPort is the port forwarded to on the pod. For a service it is the
	// service port's targetPort, which may differ from TargetPort.
	podPort   int
	stopChan  chan struct{}
	readyChan chan struct{}
}

// Manager manages port forwards
type Manager struct {
	clients ClientProvider

	mutex   sync.RWMutex
	tunnels map[string]*Tunnel
	closed  bool
	// reservedPort is the port Bridge itself listens on, 0 when unknown.
	reservedPort int

	// forward runs one port forward until it is stopped or fails. portFree
	// reports whether a local port can be listened on. Both are replaced in
	// tests.
	forward  func(t *Tunnel, client k8s.ActiveClient) error
	portFree func(port int) bool
}

// NewManager creates a new tunnel manager
func NewManager(clients ClientProvider) *Manager {
	return &Manager{
		clients:  clients,
		tunnels:  make(map[string]*Tunnel),
		forward:  forwardPorts,
		portFree: localPortFree,
	}
}

// ReservePort keeps tunnels off the port Bridge itself listens on. A forward
// to it could end up on the loopback address Bridge is not using and serve a
// pod's page on Bridge's own origin.
func (m *Manager) ReservePort(port int) {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	m.reservedPort = port
}

// CreateTunnelRequest represents a request to create a tunnel
type CreateTunnelRequest struct {
	Namespace    string `json:"namespace"`
	ResourceType string `json:"resourceType"` // "pod" or "service"
	ResourceName string `json:"resourceName"`
	TargetPort   int    `json:"targetPort"`
	LocalPort    int    `json:"localPort,omitempty"` // 0 means auto-assign
}

// TunnelInfo represents tunnel info for API responses
type TunnelInfo struct {
	ID string `json:"id"`
	// Context is the Kubernetes context the tunnel was opened against. A
	// tunnel keeps forwarding to that cluster after the active context changes.
	Context      string       `json:"context"`
	Namespace    string       `json:"namespace"`
	ResourceType string       `json:"resourceType"`
	ResourceName string       `json:"resourceName"`
	PodName      string       `json:"podName,omitempty"`
	TargetPort   int          `json:"targetPort"`
	LocalPort    int          `json:"localPort"`
	Status       TunnelStatus `json:"status"`
	CreatedAt    time.Time    `json:"createdAt"`
	ErrorMsg     string       `json:"errorMsg,omitempty"`
	URL          string       `json:"url"`
}

// Create starts a new port forward against the context that is active now.
//
// The cluster connection is captured here, once. The tunnel never looks it up
// again, so it keeps pointing at the cluster it was created for when the
// active context changes, and it cannot end up in a different cluster because
// the context changed while it was starting.
func (m *Manager) Create(ctx context.Context, req CreateTunnelRequest) (*TunnelInfo, error) {
	if req.TargetPort < 1 || req.TargetPort > maxPort {
		return nil, fmt.Errorf("%w: target port %d is not between 1 and %d", ErrInvalidRequest, req.TargetPort, maxPort)
	}
	if req.LocalPort < 0 || req.LocalPort > maxPort {
		return nil, fmt.Errorf("%w: local port %d is not between 1 and %d", ErrInvalidRequest, req.LocalPort, maxPort)
	}

	active, err := m.clients.ActiveClient(ctx)
	if err != nil {
		return nil, fmt.Errorf("client not ready: %w", err)
	}

	// For services, we need to find a backing pod. No lock is held during
	// the cluster calls: a slow API server must not block List and Delete.
	podName := req.ResourceName
	podPort := req.TargetPort
	if strings.ToLower(req.ResourceType) == "service" {
		foundPod, foundPort, err := findPodForService(ctx, active.Clientset, req.Namespace, req.ResourceName, req.TargetPort)
		if err != nil {
			return nil, fmt.Errorf("failed to find pod for service: %w", err)
		}
		podName, podPort = foundPod, foundPort
	}

	m.mutex.Lock()
	if m.closed {
		m.mutex.Unlock()
		return nil, ErrClosed
	}

	// Use provided local port or auto-assign
	localPort := req.LocalPort
	if localPort == 0 {
		localPort = m.findAvailablePort()
		if localPort == 0 {
			m.mutex.Unlock()
			return nil, fmt.Errorf("no free local port found from %d upwards", firstAutoPort)
		}
	} else if err := m.checkPort(localPort); err != nil {
		m.mutex.Unlock()
		return nil, err
	}

	tunnel := &Tunnel{
		// Generate unique ID
		ID:           uuid.New().String()[:8],
		Context:      active.Context,
		Namespace:    req.Namespace,
		ResourceType: req.ResourceType,
		ResourceName: req.ResourceName,
		PodName:      podName,
		TargetPort:   req.TargetPort,
		podPort:      podPort,
		LocalPort:    localPort,
		Status:       TunnelStatusActive,
		CreatedAt:    time.Now(),
		stopChan:     make(chan struct{}),
		readyChan:    make(chan struct{}),
	}
	m.tunnels[tunnel.ID] = tunnel
	info := tunnel.toInfo()
	m.mutex.Unlock()

	// Start port forward in goroutine
	go m.run(tunnel, active)

	return info, nil
}

// findPodForService picks a pod behind a service and the port on that pod
// that the service port leads to.
//
// A service port and the port its pods listen on are often different numbers
// (port 80, targetPort 8080). The port forward goes to the pod, so the service
// port is translated the way the cluster would route it.
func findPodForService(ctx context.Context, clientset kubernetes.Interface, namespace, serviceName string, servicePort int) (string, int, error) {
	// Get the service to find its selector
	svc, err := clientset.CoreV1().Services(namespace).Get(ctx, serviceName, metav1.GetOptions{})
	if err != nil {
		return "", 0, fmt.Errorf("failed to get service: %w", err)
	}

	if len(svc.Spec.Selector) == 0 {
		return "", 0, fmt.Errorf("service has no selector")
	}

	// Find pods matching the selector. All of them, not just the first one
	// the API returns: that one may be completed or terminating while others
	// are running.
	pods, err := clientset.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{
		LabelSelector: labels.SelectorFromSet(labels.Set(svc.Spec.Selector)).String(),
	})
	if err != nil {
		return "", 0, fmt.Errorf("failed to list pods: %w", err)
	}

	if len(pods.Items) == 0 {
		return "", 0, fmt.Errorf("no pods found for service")
	}

	// The first running pod; without one, the first pod anyway, so the
	// failure names a pod the user can look at.
	pod := &pods.Items[0]
	for i := range pods.Items {
		candidate := &pods.Items[i]
		if candidate.Status.Phase == corev1.PodRunning && candidate.DeletionTimestamp == nil {
			pod = candidate
			break
		}
	}

	podPort, err := podPortForService(svc, pod, servicePort)
	if err != nil {
		return "", 0, err
	}
	return pod.Name, podPort, nil
}

// podPortForService translates a service port into the port of the given pod
// that it targets. A number that is not one of the service's ports is used as
// it is: it is then taken to be a port of the pod.
func podPortForService(svc *corev1.Service, pod *corev1.Pod, servicePort int) (int, error) {
	for _, port := range svc.Spec.Ports {
		if int(port.Port) != servicePort {
			continue
		}
		if port.Protocol != "" && port.Protocol != corev1.ProtocolTCP {
			// The same number can be declared for TCP and UDP; only TCP can be forwarded.
			continue
		}
		target := port.TargetPort
		switch {
		case target.Type == intstr.Int && target.IntValue() > 0:
			return target.IntValue(), nil
		case target.Type == intstr.String && target.String() != "":
			for _, container := range pod.Spec.Containers {
				for _, containerPort := range container.Ports {
					if containerPort.Name == target.String() {
						return int(containerPort.ContainerPort), nil
					}
				}
			}
			return 0, fmt.Errorf("service port %d targets the port named %q, which pod %s does not declare", servicePort, target.String(), pod.Name)
		default:
			// No targetPort: the pod port is the service port.
			return servicePort, nil
		}
	}
	return servicePort, nil
}

// List returns all tunnels, oldest first.
func (m *Manager) List() []TunnelInfo {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	result := make([]TunnelInfo, 0, len(m.tunnels))
	for _, t := range m.tunnels {
		result = append(result, *t.toInfo())
	}
	sort.Slice(result, func(i, j int) bool {
		if !result[i].CreatedAt.Equal(result[j].CreatedAt) {
			return result[i].CreatedAt.Before(result[j].CreatedAt)
		}
		return result[i].ID < result[j].ID
	})
	return result
}

// Delete stops and removes a tunnel
func (m *Manager) Delete(id string) error {
	m.mutex.Lock()
	defer m.mutex.Unlock()

	tunnel, exists := m.tunnels[id]
	if !exists {
		return fmt.Errorf("tunnel %s not found", id)
	}

	// Stop the port forward
	close(tunnel.stopChan)

	delete(m.tunnels, id)
	return nil
}

// StopAll stops and removes every tunnel.
func (m *Manager) StopAll() {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	m.stopAllLocked()
}

// Close stops every tunnel and refuses new ones. It is used when the server
// shuts down and is safe to call more than once.
func (m *Manager) Close() {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	m.closed = true
	m.stopAllLocked()
}

func (m *Manager) stopAllLocked() {
	for id, tunnel := range m.tunnels {
		close(tunnel.stopChan)
		delete(m.tunnels, id)
	}
}

// Get returns a specific tunnel
func (m *Manager) Get(id string) (*TunnelInfo, error) {
	m.mutex.RLock()
	defer m.mutex.RUnlock()

	tunnel, exists := m.tunnels[id]
	if !exists {
		return nil, fmt.Errorf("tunnel %s not found", id)
	}

	return tunnel.toInfo(), nil
}

func (t *Tunnel) toInfo() *TunnelInfo {
	return &TunnelInfo{
		ID:           t.ID,
		Context:      t.Context,
		Namespace:    t.Namespace,
		ResourceType: t.ResourceType,
		ResourceName: t.ResourceName,
		PodName:      t.PodName,
		TargetPort:   t.TargetPort,
		LocalPort:    t.LocalPort,
		Status:       t.Status,
		CreatedAt:    t.CreatedAt,
		ErrorMsg:     t.ErrorMsg,
		URL:          fmt.Sprintf("http://localhost:%d", t.LocalPort),
	}
}

// portUsedByTunnel reports whether a tunnel that is still forwarding holds the
// local port. The caller must hold the lock.
func (m *Manager) portUsedByTunnel(port int) bool {
	for _, t := range m.tunnels {
		if t.LocalPort == port && t.Status == TunnelStatusActive {
			return true
		}
	}
	return false
}

// checkPort returns an ErrPortInUse that says who holds the port, or nil when a
// tunnel can use it. The caller must hold the lock.
func (m *Manager) checkPort(port int) error {
	switch {
	case port == m.reservedPort:
		return fmt.Errorf("%w: Bridge itself listens on port %d", ErrPortInUse, port)
	case m.portUsedByTunnel(port):
		return fmt.Errorf("%w: port %d is used by another port forward", ErrPortInUse, port)
	case !m.portFree(port):
		return fmt.Errorf("%w: port %d is used by another program on this machine, or cannot be listened on", ErrPortInUse, port)
	}
	return nil
}

// findAvailablePort returns a local port that neither another tunnel nor
// another program on this machine is using, or 0 if there is none. The caller
// must hold the lock.
func (m *Manager) findAvailablePort() int {
	// Start from a reasonable port range
	for port := firstAutoPort; port <= maxPort; port++ {
		if m.checkPort(port) == nil {
			return port
		}
	}
	return 0
}

// loopbackFamilies reports which loopback addresses this machine can listen
// on at all, so a missing address family is not mistaken for a busy port.
var loopbackFamilies = sync.OnceValue(func() [2]bool {
	return [2]bool{canListen("tcp4", "127.0.0.1", 0), canListen("tcp6", "::1", 0)}
})

func canListen(network, host string, port int) bool {
	listener, err := net.Listen(network, net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return false
	}
	listener.Close()
	return true
}

// localPortFree reports whether the port can be listened on right now. The
// port forwarder binds 127.0.0.1 and ::1 and is content with either one, so
// the port only counts as free when no other program holds it on any of the
// loopback addresses this machine has. Otherwise a forward could share its
// port number with that program, and "localhost" would reach one or the other
// depending on the address family the client picks.
//
// Listening alone does not prove that: macOS and the BSDs let a listener on
// 127.0.0.1 coexist with one on 0.0.0.0, and the more specific one then takes
// over the other's loopback traffic. So the port must also refuse connections.
func localPortFree(port int) bool {
	families := loopbackFamilies()
	if families[0] && (acceptsConnections("tcp4", "127.0.0.1", port) || !canListen("tcp4", "127.0.0.1", port)) {
		return false
	}
	if families[1] && (acceptsConnections("tcp6", "::1", port) || !canListen("tcp6", "::1", port)) {
		return false
	}
	return true
}

// acceptsConnections reports whether something is listening on the address.
func acceptsConnections(network, host string, port int) bool {
	conn, err := net.DialTimeout(network, net.JoinHostPort(host, strconv.Itoa(port)), portProbeTimeout)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// run forwards until the tunnel is stopped or fails, and records a failure.
func (m *Manager) run(tunnel *Tunnel, client k8s.ActiveClient) {
	defer func() {
		if r := recover(); r != nil {
			m.setTunnelError(tunnel, fmt.Errorf("panic: %v", r))
		}
	}()

	if err := m.forward(tunnel, client); err != nil {
		m.setTunnelError(tunnel, err)
	}
}

// forwardPorts runs the port forward (blocks until stopped or error).
func forwardPorts(tunnel *Tunnel, client k8s.ActiveClient) error {
	if client.Clientset == nil || client.Config == nil {
		return k8s.ErrClientNotReady
	}

	// Always forward to a pod (PodName is set even for services). Building
	// the URL with the REST client keeps a path prefix in the server address,
	// as used by API servers behind a proxy.
	requestURL := client.Clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Namespace(tunnel.Namespace).
		Name(tunnel.PodName).
		SubResource("portforward").
		URL()

	transport, upgrader, err := spdy.RoundTripperFor(client.Config)
	if err != nil {
		return err
	}

	dialer := spdy.NewDialer(upgrader, &http.Client{Transport: transport}, http.MethodPost, requestURL)

	ports := []string{fmt.Sprintf("%d:%d", tunnel.LocalPort, tunnel.podPort)}

	forwarder, err := portforward.New(dialer, ports, tunnel.stopChan, tunnel.readyChan, io.Discard, io.Discard)
	if err != nil {
		return err
	}

	return forwarder.ForwardPorts()
}

func (m *Manager) setTunnelError(tunnel *Tunnel, err error) {
	m.mutex.Lock()
	defer m.mutex.Unlock()
	tunnel.Status = TunnelStatusDead
	tunnel.ErrorMsg = err.Error()
}
