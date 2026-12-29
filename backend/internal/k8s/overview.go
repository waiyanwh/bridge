package k8s

import (
	"context"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// Kinds the overview counts, as Availability names them.
const (
	OverviewNodes        = "nodes"
	OverviewNamespaces   = "namespaces"
	OverviewAccessGrants = "accessGrants"
)

// OverviewResources is what the cluster overview is built from.
type OverviewResources struct {
	Nodes []corev1.Node
	// NodeUsage is empty when the cluster has no metrics API or it is not open
	// to the user.
	NodeUsage  NodeUsage
	Namespaces []corev1.Namespace
	// AccessAccounts are the ServiceAccounts of the access grants Bridge manages.
	AccessAccounts []corev1.ServiceAccount

	Availability
}

// ListOverviewResources makes the lookups of the overview concurrently.
//
// A kind that cannot be listed is reported in Availability, with one
// exception: when listing nodes fails for another reason than a missing
// permission, the cluster cannot be reached or does not accept the
// credentials, and that error is returned.
func ListOverviewResources(ctx context.Context, clientset kubernetes.Interface) (*OverviewResources, error) {
	return listOverviewResources(ctx, clientset, nodeUsageFrom(clientset))
}

func listOverviewResources(ctx context.Context, clientset kubernetes.Interface, readUsage nodeUsageReader) (*OverviewResources, error) {
	// Cancelled as soon as the answer is known to be an error, so that nobody
	// waits for the other lookups.
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()

	resources := &OverviewResources{}
	counted := []lookup{
		{OverviewNodes, func(ctx context.Context) error {
			list, err := clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
			if err != nil {
				if !apierrors.IsForbidden(err) {
					cancel()
				}
				return err
			}
			resources.Nodes = list.Items
			return nil
		}},
		{OverviewNamespaces, func(ctx context.Context) error {
			list, err := clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
			if err == nil {
				resources.Namespaces = list.Items
			}
			return err
		}},
		{OverviewAccessGrants, func(ctx context.Context) error {
			list, err := clientset.CoreV1().ServiceAccounts("").List(ctx, metav1.ListOptions{
				LabelSelector: LabelManagedBy + "=" + ManagedByBridge,
			})
			if err == nil {
				resources.AccessAccounts = list.Items
			}
			return err
		}},
	}
	usage := lookup{"metrics", func(ctx context.Context) (err error) {
		resources.NodeUsage, err = readUsage(ctx)
		return err
	}}

	errs := runLookups(ctx, append(counted, usage)...)
	if err := errs[0]; err != nil && !apierrors.IsForbidden(err) {
		return nil, err
	}
	// Missing metrics are not a missing kind: NodeUsage says which nodes report.
	resources.Availability = availabilityOf(counted, errs[:len(counted)])
	return resources, nil
}
