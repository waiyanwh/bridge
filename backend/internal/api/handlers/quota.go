package handlers

import (
	"sort"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

// Units of a QuotaResource's HardValue and UsedValue.
const (
	QuotaUnitCPU   = "cpu"   // millicores
	QuotaUnitBytes = "bytes" // memory and storage
	QuotaUnitCount = "count" // objects and devices
)

// Groups of quota resources, for presentation.
const (
	QuotaGroupCompute = "compute"
	QuotaGroupStorage = "storage"
	QuotaGroupObjects = "objects"
)

// QuotaResource is one limit of a ResourceQuota and how much of it is used.
type QuotaResource struct {
	Name  string `json:"name"` // the key in the quota, e.g. "requests.cpu"
	Group string `json:"group"`
	Unit  string `json:"unit"`
	Hard  string `json:"hard"` // Kubernetes quantity, e.g. "20Gi"
	// Used is empty while the cluster has not counted the usage yet, which is
	// the case for a moment after a quota is created or changed.
	Used      string `json:"used"`
	HardValue int64  `json:"hardValue"` // in Unit
	UsedValue int64  `json:"usedValue"` // in Unit
	// Percent is 0 for a limit of 0.
	Percent float64 `json:"percent"`
}

// quotaResources returns every limit of a quota, sorted by name. The limit in
// the status is the one being enforced; one that is only in the spec has not
// been picked up by the cluster yet.
func quotaResources(q *corev1.ResourceQuota) []QuotaResource {
	hard := make(corev1.ResourceList, len(q.Spec.Hard))
	for name, quantity := range q.Spec.Hard {
		hard[name] = quantity
	}
	for name, quantity := range q.Status.Hard {
		hard[name] = quantity
	}

	result := make([]QuotaResource, 0, len(hard))
	for name, limit := range hard {
		group, unit := classifyQuotaResource(string(name))
		item := QuotaResource{
			Name:      string(name),
			Group:     group,
			Unit:      unit,
			Hard:      limit.String(),
			HardValue: quotaValue(limit, unit),
		}
		if used, ok := q.Status.Used[name]; ok {
			item.Used = used.String()
			item.UsedValue = quotaValue(used, unit)
			if item.HardValue > 0 {
				item.Percent = float64(item.UsedValue) / float64(item.HardValue) * 100
			}
		}
		result = append(result, item)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Name < result[j].Name })
	return result
}

func quotaValue(quantity resource.Quantity, unit string) int64 {
	if unit == QuotaUnitCPU {
		return quantity.MilliValue()
	}
	return quantity.Value()
}

// classifyQuotaResource says what a key of a ResourceQuota measures. See
// https://kubernetes.io/docs/concepts/policy/resource-quotas/ for the keys.
func classifyQuotaResource(name string) (group, unit string) {
	// Limits of one storage class: "<class>.storageclass.storage.k8s.io/<key>".
	// Volume attributes classes use the same form.
	if class, key, found := strings.Cut(name, "/"); found && strings.HasSuffix(class, "class.storage.k8s.io") {
		if key == string(corev1.ResourceRequestsStorage) {
			return QuotaGroupStorage, QuotaUnitBytes
		}
		return QuotaGroupStorage, QuotaUnitCount
	}

	resourceName := name
	isRequestOrLimit := false
	for _, prefix := range []string{"requests.", "limits."} {
		if rest, found := strings.CutPrefix(name, prefix); found {
			resourceName, isRequestOrLimit = rest, true
		}
	}
	switch {
	case resourceName == string(corev1.ResourceCPU):
		return QuotaGroupCompute, QuotaUnitCPU
	case resourceName == string(corev1.ResourceMemory), strings.HasPrefix(resourceName, corev1.ResourceHugePagesPrefix):
		return QuotaGroupCompute, QuotaUnitBytes
	case resourceName == string(corev1.ResourceEphemeralStorage), name == string(corev1.ResourceRequestsStorage):
		return QuotaGroupStorage, QuotaUnitBytes
	case isRequestOrLimit:
		// Extended resources, e.g. requests.nvidia.com/gpu.
		return QuotaGroupCompute, QuotaUnitCount
	}
	return QuotaGroupObjects, QuotaUnitCount
}
