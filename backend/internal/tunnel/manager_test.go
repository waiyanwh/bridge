package tunnel

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"github.com/waiyan/bridge/internal/k8s"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
)

func servicePod(name string, phase corev1.PodPhase, ports ...corev1.ContainerPort) *corev1.Pod {
	return &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop", Labels: map[string]string{"app": "web"}},
		Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "web", Ports: ports}}},
		Status:     corev1.PodStatus{Phase: phase},
	}
}

func webService(ports ...corev1.ServicePort) *corev1.Service {
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "shop"},
		Spec:       corev1.ServiceSpec{Selector: map[string]string{"app": "web"}, Ports: ports},
	}
}

func TestPodPortForService(t *testing.T) {
	pod := servicePod("web-1", corev1.PodRunning,
		corev1.ContainerPort{Name: "http", ContainerPort: 8080},
		corev1.ContainerPort{Name: "metrics", ContainerPort: 9102},
	)
	svc := webService(
		corev1.ServicePort{Port: 80, TargetPort: intstr.FromInt32(8080)},
		corev1.ServicePort{Port: 81, TargetPort: intstr.FromString("metrics")},
		corev1.ServicePort{Port: 82},
		corev1.ServicePort{Port: 53, Protocol: corev1.ProtocolUDP, TargetPort: intstr.FromInt32(5353)},
		corev1.ServicePort{Port: 53, Protocol: corev1.ProtocolTCP, TargetPort: intstr.FromInt32(5300)},
		corev1.ServicePort{Port: 83, TargetPort: intstr.FromString("admin")},
	)

	tests := []struct {
		name        string
		servicePort int
		want        int
		wantErr     string
	}{
		{name: "numeric target port", servicePort: 80, want: 8080},
		{name: "named target port", servicePort: 81, want: 9102},
		{name: "no target port", servicePort: 82, want: 82},
		{name: "TCP wins over UDP on the same number", servicePort: 53, want: 5300},
		{name: "not a service port", servicePort: 9999, want: 9999},
		{name: "named port the pod lacks", servicePort: 83, wantErr: `named "admin"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := podPortForService(svc, pod, tt.servicePort)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("error = %v, want one containing %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tt.want {
				t.Fatalf("pod port = %d, want %d", got, tt.want)
			}
		})
	}
}

func TestFindPodForService(t *testing.T) {
	svc := webService(corev1.ServicePort{Port: 80, TargetPort: intstr.FromString("http")})
	finished := servicePod("web-0", corev1.PodSucceeded, corev1.ContainerPort{Name: "http", ContainerPort: 8080})
	running := servicePod("web-1", corev1.PodRunning, corev1.ContainerPort{Name: "http", ContainerPort: 8080})
	other := servicePod("unrelated", corev1.PodRunning)
	other.Labels = map[string]string{"app": "other"}

	t.Run("prefers a running pod and translates the port", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(svc, finished, running, other)
		pod, port, err := findPodForService(context.Background(), clientset, "shop", "web", 80)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if pod != "web-1" || port != 8080 {
			t.Fatalf("got %s:%d, want web-1:8080", pod, port)
		}
	})

	t.Run("no pods", func(t *testing.T) {
		clientset := fake.NewSimpleClientset(svc, other)
		if _, _, err := findPodForService(context.Background(), clientset, "shop", "web", 80); err == nil {
			t.Fatal("expected an error when no pod matches the selector")
		}
	})

	t.Run("no selector", func(t *testing.T) {
		bare := webService(corev1.ServicePort{Port: 80})
		bare.Spec.Selector = nil
		clientset := fake.NewSimpleClientset(bare, running)
		if _, _, err := findPodForService(context.Background(), clientset, "shop", "web", 80); err == nil {
			t.Fatal("expected an error for a service without a selector")
		}
	})
}

type fakeClients struct{}

func (fakeClients) ActiveClient(context.Context) (k8s.ActiveClient, error) {
	return k8s.ActiveClient{Context: "alpha"}, nil
}

// newTestManager returns a manager whose tunnels forward nothing until stopped.
func newTestManager(t *testing.T) *Manager {
	t.Helper()
	m := NewManager(fakeClients{})
	m.forward = func(tunnel *Tunnel, _ k8s.ActiveClient) error {
		<-tunnel.stopChan
		return nil
	}
	t.Cleanup(m.Close)
	return m
}

func podTunnel(localPort int) CreateTunnelRequest {
	return CreateTunnelRequest{Namespace: "shop", ResourceType: "pod", ResourceName: "web-1", TargetPort: 8080, LocalPort: localPort}
}

// listenLoopback occupies a free port on one loopback address, the way another
// program (or Bridge itself) would.
func listenLoopback(t *testing.T, network, host string) int {
	t.Helper()
	listener, err := net.Listen(network, net.JoinHostPort(host, "0"))
	if err != nil {
		t.Skipf("this machine cannot listen on %s: %v", host, err)
	}
	t.Cleanup(func() { listener.Close() })
	return listener.Addr().(*net.TCPAddr).Port
}

// Bridge listens on 127.0.0.1 only. A forward to the same port number could
// still bind [::1] and serve a pod's page on Bridge's origin. Before the fix
// an explicit port was only compared with the other tunnels' ports.
func TestCreateRefusesAnExplicitPortThatIsTaken(t *testing.T) {
	for _, tt := range []struct{ name, network, host string }{
		{name: "on 127.0.0.1 only", network: "tcp4", host: "127.0.0.1"},
		{name: "on ::1 only", network: "tcp6", host: "::1"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			m := newTestManager(t)
			port := listenLoopback(t, tt.network, tt.host)

			if _, err := m.Create(context.Background(), podTunnel(port)); !errors.Is(err, ErrPortInUse) {
				t.Fatalf("error = %v, want ErrPortInUse", err)
			}
			if tunnels := m.List(); len(tunnels) != 0 {
				t.Fatalf("a refused tunnel was recorded: %v", tunnels)
			}
			if localPortFree(port) {
				t.Fatal("the port counts as free for automatic assignment")
			}
		})
	}
}

func TestCreateRefusesBridgesOwnPort(t *testing.T) {
	m := newTestManager(t)
	// A probe cannot be relied on for this one, e.g. when Bridge listens on
	// every interface.
	m.portFree = func(int) bool { return true }
	m.ReservePort(firstAutoPort)

	if _, err := m.Create(context.Background(), podTunnel(firstAutoPort)); !errors.Is(err, ErrPortInUse) {
		t.Fatalf("error = %v, want ErrPortInUse", err)
	}
	info, err := m.Create(context.Background(), podTunnel(0))
	if err != nil || info.LocalPort != firstAutoPort+1 {
		t.Fatalf("automatic port = %+v, %v; want the one after Bridge's", info, err)
	}
}

func TestCreateWithExplicitPort(t *testing.T) {
	m := newTestManager(t)
	taken := map[int]bool{9001: true}
	m.portFree = func(port int) bool { return !taken[port] }

	info, err := m.Create(context.Background(), podTunnel(9000))
	if err != nil || info.LocalPort != 9000 {
		t.Fatalf("Create on a free port = %+v, %v", info, err)
	}
	if _, err := m.Create(context.Background(), podTunnel(9000)); !errors.Is(err, ErrPortInUse) {
		t.Fatalf("second tunnel on the port: error = %v, want ErrPortInUse", err)
	}
	info, err = m.Create(context.Background(), podTunnel(0))
	if err != nil || info.LocalPort != 9002 {
		t.Fatalf("automatic port = %+v, %v; want 9002", info, err)
	}
}

func TestAcceptsConnections(t *testing.T) {
	port := listenLoopback(t, "tcp4", "127.0.0.1")
	if !acceptsConnections("tcp4", "127.0.0.1", port) {
		t.Fatal("a listening port was not noticed")
	}
}
