package k8s

import (
	"context"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// Kinds of a topology, as Availability names them.
const (
	TopologyIngresses   = "ingresses"
	TopologyServices    = "services"
	TopologyDeployments = "deployments"
	TopologyPods        = "pods"
	// TopologyReplicaSets are not drawn. They tell which deployment owns a pod.
	TopologyReplicaSets = "replicaSets"
)

// TopologyResources is what the topology of one namespace is built from.
type TopologyResources struct {
	Ingresses   []networkingv1.Ingress
	Services    []corev1.Service
	Deployments []appsv1.Deployment
	Pods        []corev1.Pod
	ReplicaSets []appsv1.ReplicaSet

	Availability
}

// ListTopologyResources lists every kind of the topology once, concurrently.
//
// A kind that cannot be listed is reported in Availability. When none of the
// kinds the map draws could be listed the request has failed (expired
// credentials, unreachable cluster, no access to the namespace) and the first
// error is returned.
func ListTopologyResources(ctx context.Context, clientset kubernetes.Interface, namespace string) (*TopologyResources, error) {
	resources := &TopologyResources{}
	all := metav1.ListOptions{}

	lookups := []lookup{
		{TopologyIngresses, func(ctx context.Context) error {
			list, err := clientset.NetworkingV1().Ingresses(namespace).List(ctx, all)
			if err == nil {
				resources.Ingresses = list.Items
			}
			return err
		}},
		{TopologyServices, func(ctx context.Context) error {
			list, err := clientset.CoreV1().Services(namespace).List(ctx, all)
			if err == nil {
				resources.Services = list.Items
			}
			return err
		}},
		{TopologyDeployments, func(ctx context.Context) error {
			list, err := clientset.AppsV1().Deployments(namespace).List(ctx, all)
			if err == nil {
				resources.Deployments = list.Items
			}
			return err
		}},
		{TopologyPods, func(ctx context.Context) error {
			list, err := clientset.CoreV1().Pods(namespace).List(ctx, all)
			if err == nil {
				resources.Pods = list.Items
			}
			return err
		}},
		{TopologyReplicaSets, func(ctx context.Context) error {
			list, err := clientset.AppsV1().ReplicaSets(namespace).List(ctx, all)
			if err == nil {
				resources.ReplicaSets = list.Items
			}
			return err
		}},
	}
	errs := runLookups(ctx, lookups...)

	drawn := false
	for i, err := range errs {
		if err == nil && lookups[i].kind != TopologyReplicaSets {
			drawn = true
		}
	}
	if !drawn {
		return nil, errs[0]
	}

	resources.Availability = availabilityOf(lookups, errs)
	return resources, nil
}
