package mcp

import (
	"context"
	"errors"
	"io"

	"github.com/waiyan/bridge/internal/k8s"
	corev1 "k8s.io/api/core/v1"
)

// Reader is all a tool can do with a cluster. It must stay free of anything that
// changes one, opens a connection into a workload, or returns the value of a
// Secret. Everything it returns is a description made for display.
//
// An empty namespace means all namespaces where a method lists something.
type Reader interface {
	Overview(ctx context.Context) (*k8s.ClusterOverview, error)
	Namespaces(ctx context.Context) ([]string, error)

	Pods(ctx context.Context, namespace, labelSelector string) ([]k8s.PodInfo, error)
	Pod(ctx context.Context, namespace, name string) (*k8s.PodDetail, error)
	// PodLogs opens the log as it is now; it does not follow it. It returns the
	// name of the container too, which is the first one by default.
	PodLogs(ctx context.Context, namespace, pod string, options LogOptions) (container string, log io.ReadCloser, err error)
	Events(ctx context.Context, namespace string, filter k8s.EventFilter) ([]k8s.EventInfo, error)

	Workloads(ctx context.Context, namespace string, kinds ...string) (*k8s.WorkloadList, error)
	Workload(ctx context.Context, namespace, kind, name string) (*k8s.WorkloadDetail, error)
	Autoscalers(ctx context.Context, namespace string) ([]k8s.HPAInfo, error)

	Services(ctx context.Context, namespace string) (*k8s.ServiceList, error)
	Ingresses(ctx context.Context, namespace string) ([]k8s.IngressInfo, error)
	NetworkPolicies(ctx context.Context, namespace string) ([]k8s.NetworkPolicyInfo, error)

	Nodes(ctx context.Context) (*k8s.NodeList, error)
	Node(ctx context.Context, name string) (*k8s.NodeDetail, error)
	Storage(ctx context.Context, namespace string) (*k8s.StorageList, error)

	ConfigMaps(ctx context.Context, namespace string) ([]k8s.ConfigMapInfo, error)
	ConfigMap(ctx context.Context, namespace, name string) (*k8s.ConfigMapInfo, error)
	SecretKeys(ctx context.Context, namespace string) ([]k8s.SecretKeysInfo, error)
	// ResourceYAML takes the kinds of k8s.ReadableKinds, which leave out Secret.
	ResourceYAML(ctx context.Context, kind, namespace, name string) (string, error)

	HelmReleases(ctx context.Context, namespace string) ([]k8s.HelmReleaseInfo, error)
	HelmRevisions(ctx context.Context, namespace, name string) ([]k8s.HelmRevisionInfo, error)
}

// LogOptions selects the part of a log to read. Zero values do not limit it,
// except that Container defaults to the first one.
type LogOptions struct {
	Container    string
	TailLines    int64
	SinceSeconds int64
	Previous     bool
}

// Clusters gives access to the contexts of the kubeconfig.
type Clusters interface {
	Contexts() ([]k8s.ContextSummary, error)
	// Reader returns the reader of one context. The error wraps
	// k8s.ErrUnknownContext when the kubeconfig does not have it.
	Reader(contextName string) (Reader, error)
}

// kubeconfigClusters are the contexts of the kubeconfig, connected the way the
// Bridge app does it.
type kubeconfigClusters struct {
	pool *k8s.ContextPool
}

// NewKubeconfigClusters returns the clusters of the user's kubeconfig. Every
// connection to them is read-only.
func NewKubeconfigClusters() (Clusters, error) {
	pool, err := k8s.NewContextPool(ReadOnlyTransport)
	if err != nil {
		return nil, err
	}
	return kubeconfigClusters{pool}, nil
}

func (c kubeconfigClusters) Contexts() ([]k8s.ContextSummary, error) { return c.pool.Contexts() }

func (c kubeconfigClusters) Reader(contextName string) (Reader, error) {
	service, err := c.pool.Service(contextName)
	if err != nil {
		return nil, err
	}
	return serviceReader{service: service, contextName: contextName}, nil
}

// serviceReader is the Reader of one context. It is the only code of the package
// that has a Kubernetes client in its hands.
type serviceReader struct {
	service     *k8s.Service
	contextName string
}

// pin makes every client lookup fail that would not return this context's.
func (r serviceReader) pin(ctx context.Context) context.Context {
	return k8s.WithExpectedContext(ctx, r.contextName)
}

func (r serviceReader) Overview(ctx context.Context) (*k8s.ClusterOverview, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.GetClusterOverview(ctx, client)
}

func (r serviceReader) Namespaces(ctx context.Context) ([]string, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListNamespaceNames(ctx, client)
}

func (r serviceReader) Pods(ctx context.Context, namespace, labelSelector string) ([]k8s.PodInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListPodInfos(ctx, client, namespace, labelSelector)
}

func (r serviceReader) Pod(ctx context.Context, namespace, name string) (*k8s.PodDetail, error) {
	return r.service.GetPodDetail(r.pin(ctx), namespace, name)
}

func (r serviceReader) PodLogs(ctx context.Context, namespace, pod string, options LogOptions) (string, io.ReadCloser, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return "", nil, err
	}
	container := options.Container
	if container == "" {
		if container, err = k8s.DefaultContainerName(ctx, client, namespace, pod); err != nil {
			return "", nil, err
		}
	}
	podOptions := &corev1.PodLogOptions{Container: container, Previous: options.Previous, Follow: false}
	if options.TailLines > 0 {
		podOptions.TailLines = &options.TailLines
	}
	if options.SinceSeconds > 0 {
		podOptions.SinceSeconds = &options.SinceSeconds
	}
	log, err := k8s.OpenPodLogs(ctx, client, namespace, pod, podOptions)
	return container, log, err
}

func (r serviceReader) Events(ctx context.Context, namespace string, filter k8s.EventFilter) ([]k8s.EventInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListEvents(ctx, client, namespace, filter)
}

func (r serviceReader) Workloads(ctx context.Context, namespace string, kinds ...string) (*k8s.WorkloadList, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListWorkloads(ctx, client, namespace, kinds...)
}

func (r serviceReader) Workload(ctx context.Context, namespace, kind, name string) (*k8s.WorkloadDetail, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.GetWorkload(ctx, client, namespace, kind, name)
}

func (r serviceReader) Autoscalers(ctx context.Context, namespace string) ([]k8s.HPAInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListHPAs(ctx, client, namespace)
}

func (r serviceReader) Services(ctx context.Context, namespace string) (*k8s.ServiceList, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListServices(ctx, client, namespace)
}

func (r serviceReader) Ingresses(ctx context.Context, namespace string) ([]k8s.IngressInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListIngresses(ctx, client, namespace)
}

func (r serviceReader) NetworkPolicies(ctx context.Context, namespace string) ([]k8s.NetworkPolicyInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListNetworkPolicies(ctx, client, namespace)
}

func (r serviceReader) Nodes(ctx context.Context) (*k8s.NodeList, error) {
	return r.service.ListNodes(r.pin(ctx))
}

func (r serviceReader) Node(ctx context.Context, name string) (*k8s.NodeDetail, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.GetNode(ctx, client, name)
}

func (r serviceReader) Storage(ctx context.Context, namespace string) (*k8s.StorageList, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListStorage(ctx, client, namespace)
}

func (r serviceReader) ConfigMaps(ctx context.Context, namespace string) ([]k8s.ConfigMapInfo, error) {
	return r.service.ListConfigMaps(r.pin(ctx), namespace)
}

func (r serviceReader) ConfigMap(ctx context.Context, namespace, name string) (*k8s.ConfigMapInfo, error) {
	return r.service.GetConfigMap(r.pin(ctx), namespace, name)
}

func (r serviceReader) SecretKeys(ctx context.Context, namespace string) ([]k8s.SecretKeysInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListSecretKeys(ctx, client, namespace)
}

func (r serviceReader) ResourceYAML(ctx context.Context, kind, namespace, name string) (string, error) {
	ref, _, ok := k8s.ReadableResource(kind, namespace, name)
	if !ok {
		return "", errors.New("this kind of object cannot be read as YAML")
	}
	client, err := r.service.DynamicClient(r.pin(ctx))
	if err != nil {
		return "", err
	}
	return k8s.GetResourceYAML(ctx, client, ref)
}

func (r serviceReader) HelmReleases(ctx context.Context, namespace string) ([]k8s.HelmReleaseInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListHelmReleases(ctx, client, namespace)
}

func (r serviceReader) HelmRevisions(ctx context.Context, namespace, name string) ([]k8s.HelmRevisionInfo, error) {
	client, err := r.service.GetClientset(r.pin(ctx))
	if err != nil {
		return nil, err
	}
	return k8s.ListHelmRevisions(ctx, client, namespace, name)
}
