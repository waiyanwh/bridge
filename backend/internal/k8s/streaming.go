package k8s

import (
	"context"
	"fmt"
	"io"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/tools/remotecommand"
)

// The operations in this file are used by long-lived streams (pod logs,
// aggregated logs, exec). Each takes the client to use explicitly instead of
// looking up the active one, so a stream keeps talking to the cluster it was
// opened for, whatever the active context becomes in the meantime.

// DefaultContainerName returns the name of a pod's first container.
func DefaultContainerName(ctx context.Context, clientset kubernetes.Interface, namespace, podName string) (string, error) {
	pod, err := clientset.CoreV1().Pods(namespace).Get(ctx, podName, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("failed to get pod %s/%s: %w", namespace, podName, err)
	}
	if len(pod.Spec.Containers) == 0 {
		return "", fmt.Errorf("pod %s/%s has no containers", namespace, podName)
	}
	return pod.Spec.Containers[0].Name, nil
}

// OpenPodLogs opens a pod's log stream. The stream ends when ctx is cancelled.
func OpenPodLogs(ctx context.Context, clientset kubernetes.Interface, namespace, podName string, opts *corev1.PodLogOptions) (io.ReadCloser, error) {
	stream, err := clientset.CoreV1().Pods(namespace).GetLogs(podName, opts).Stream(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get logs for pod %s/%s: %w", namespace, podName, err)
	}
	return stream, nil
}

// ListPodsBySelector lists the pods in a namespace that match a label selector.
func ListPodsBySelector(ctx context.Context, clientset kubernetes.Interface, namespace, selector string) ([]corev1.Pod, error) {
	pods, err := clientset.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{
		LabelSelector: selector,
	})
	if err != nil {
		return nil, err
	}
	return pods.Items, nil
}

// ListWorkloadPods lists the pods selected by a Deployment, StatefulSet or
// DaemonSet. For any other workloadType, name is used as the label selector
// itself.
func ListWorkloadPods(ctx context.Context, clientset kubernetes.Interface, namespace, workloadType, name string) ([]corev1.Pod, error) {
	var labelSelector *metav1.LabelSelector

	switch workloadType {
	case "deployment":
		deployment, err := clientset.AppsV1().Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		labelSelector = deployment.Spec.Selector

	case "statefulset":
		statefulset, err := clientset.AppsV1().StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		labelSelector = statefulset.Spec.Selector

	case "daemonset":
		daemonset, err := clientset.AppsV1().DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		labelSelector = daemonset.Spec.Selector

	default:
		// Fallback: treat as a direct selector string
		return ListPodsBySelector(ctx, clientset, namespace, name)
	}

	selector, err := workloadSelector(labelSelector)
	if err != nil {
		return nil, fmt.Errorf("%s %s/%s: %w", workloadType, namespace, name, err)
	}
	return ListPodsBySelector(ctx, clientset, namespace, selector)
}

// workloadSelector converts a workload's pod selector into a label selector
// string. A missing or empty selector is an error: as a list filter it would
// match every pod in the namespace instead of none.
func workloadSelector(labelSelector *metav1.LabelSelector) (string, error) {
	if labelSelector == nil {
		return "", fmt.Errorf("the workload has no pod selector")
	}
	selector, err := metav1.LabelSelectorAsSelector(labelSelector)
	if err != nil {
		return "", err
	}
	if selector.Empty() {
		return "", fmt.Errorf("the workload has an empty pod selector")
	}
	return selector.String(), nil
}

// NewPodExecutor prepares an interactive (TTY) command in a pod's container,
// using one connection snapshot for both the request URL and the transport.
func NewPodExecutor(active ActiveClient, namespace, podName, container string, command []string) (remotecommand.Executor, error) {
	if active.Clientset == nil || active.Config == nil {
		return nil, ErrClientNotReady
	}

	req := active.Clientset.CoreV1().RESTClient().Post().
		Resource("pods").
		Name(podName).
		Namespace(namespace).
		SubResource("exec").
		VersionedParams(&corev1.PodExecOptions{
			Container: container,
			Command:   command,
			Stdin:     true,
			Stdout:    true,
			Stderr:    true,
			TTY:       true,
		}, scheme.ParameterCodec)

	return remotecommand.NewSPDYExecutor(active.Config, "POST", req.URL())
}
