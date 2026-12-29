package k8s

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/client-go/kubernetes"
)

// nodeMetricsTimeout bounds the metrics request. Metrics are an extra: a
// metrics-server that hangs must not hold back the nodes themselves.
const nodeMetricsTimeout = 5 * time.Second

// NodeUsage is the measured usage of each node, by node name. A node that has
// not reported (yet) is not in it.
type NodeUsage map[string]corev1.ResourceList

// nodeUsageReader reads the usage of every node. Tests replace it: the fake
// clientset has no REST client to send the raw request with.
type nodeUsageReader func(ctx context.Context) (NodeUsage, error)

// nodeUsageFrom reads node usage from metrics.k8s.io with one list request. It
// is a raw request because the metrics client is a dependency of its own.
func nodeUsageFrom(clientset kubernetes.Interface) nodeUsageReader {
	return func(ctx context.Context) (NodeUsage, error) {
		ctx, cancel := context.WithTimeout(ctx, nodeMetricsTimeout)
		defer cancel()

		data, err := clientset.CoreV1().RESTClient().Get().AbsPath("/apis/metrics.k8s.io/v1beta1/nodes").DoRaw(ctx)
		if err != nil {
			return nil, fmt.Errorf("failed to list node metrics: %w", err)
		}
		var list struct {
			Items []struct {
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
				Usage corev1.ResourceList `json:"usage"`
			} `json:"items"`
		}
		if err := json.Unmarshal(data, &list); err != nil {
			return nil, fmt.Errorf("failed to read node metrics: %w", err)
		}
		usage := make(NodeUsage, len(list.Items))
		for _, item := range list.Items {
			usage[item.Metadata.Name] = item.Usage
		}
		return usage, nil
	}
}
