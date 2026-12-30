package handlers

import (
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

func resourceList(pairs map[string]string) corev1.ResourceList {
	list := corev1.ResourceList{}
	for name, quantity := range pairs {
		list[corev1.ResourceName(name)] = resource.MustParse(quantity)
	}
	return list
}

// Before the fix a quota on requests.* or limits.* was reported without any limit.
func TestResourceQuotaInfoReportsEveryLimit(t *testing.T) {
	quota := &corev1.ResourceQuota{}
	quota.Spec.Hard = resourceList(map[string]string{"requests.cpu": "10", "limits.memory": "1Gi", "count/jobs.batch": "5"})
	quota.Status.Hard = resourceList(map[string]string{"requests.cpu": "2", "limits.memory": "1Gi"})
	quota.Status.Used = resourceList(map[string]string{"requests.cpu": "500m", "limits.memory": "256Mi"})

	want := []QuotaResource{
		// Not counted by the cluster yet.
		{Name: "count/jobs.batch", Group: QuotaGroupObjects, Unit: QuotaUnitCount, Hard: "5", HardValue: 5},
		{Name: "limits.memory", Group: QuotaGroupCompute, Unit: QuotaUnitBytes, Hard: "1Gi", Used: "256Mi", HardValue: 1 << 30, UsedValue: 256 << 20, Percent: 25},
		// The enforced limit, not the one that was just written to the spec.
		{Name: "requests.cpu", Group: QuotaGroupCompute, Unit: QuotaUnitCPU, Hard: "2", Used: "500m", HardValue: 2000, UsedValue: 500, Percent: 25},
	}
	if got := resourceQuotaInfo(quota); !reflect.DeepEqual(got.Resources, want) {
		t.Errorf("got  %+v\nwant %+v", got.Resources, want)
	}
	if got := resourceQuotaInfo(&corev1.ResourceQuota{}); got.Resources == nil {
		t.Error("resources is null for a quota without limits")
	}
}

func TestResourceQuotaInfoKeepsTheSummaryFields(t *testing.T) {
	quota := &corev1.ResourceQuota{}
	quota.Status.Hard = resourceList(map[string]string{"cpu": "4", "memory": "8Gi", "pods": "0"})
	quota.Status.Used = resourceList(map[string]string{"cpu": "1", "memory": "2Gi", "pods": "0"})
	got := resourceQuotaInfo(quota)
	if got.HardCPU != "4" || got.UsedMemory != "2Gi" || got.CpuUsagePercent != 25 || got.MemoryUsagePercent != 25 || got.HardPods != "0" || got.PodsUsagePercent != 0 {
		t.Errorf("got %+v", got)
	}
}

func TestClassifyQuotaResource(t *testing.T) {
	for name, want := range map[string][2]string{
		"cpu":                       {QuotaGroupCompute, QuotaUnitCPU},
		"requests.cpu":              {QuotaGroupCompute, QuotaUnitCPU},
		"limits.cpu":                {QuotaGroupCompute, QuotaUnitCPU},
		"memory":                    {QuotaGroupCompute, QuotaUnitBytes},
		"requests.memory":           {QuotaGroupCompute, QuotaUnitBytes},
		"hugepages-2Mi":             {QuotaGroupCompute, QuotaUnitBytes},
		"requests.nvidia.com/gpu":   {QuotaGroupCompute, QuotaUnitCount},
		"requests.storage":          {QuotaGroupStorage, QuotaUnitBytes},
		"limits.ephemeral-storage":  {QuotaGroupStorage, QuotaUnitBytes},
		"pods":                      {QuotaGroupObjects, QuotaUnitCount},
		"persistentvolumeclaims":    {QuotaGroupObjects, QuotaUnitCount},
		"services.loadbalancers":    {QuotaGroupObjects, QuotaUnitCount},
		"count/deployments.apps":    {QuotaGroupObjects, QuotaUnitCount},
		"count/widgets.example.com": {QuotaGroupObjects, QuotaUnitCount},
		"gp3.storageclass.storage.k8s.io/requests.storage":       {QuotaGroupStorage, QuotaUnitBytes},
		"gp3.storageclass.storage.k8s.io/persistentvolumeclaims": {QuotaGroupStorage, QuotaUnitCount},
	} {
		if group, unit := classifyQuotaResource(name); group != want[0] || unit != want[1] {
			t.Errorf("%s: got %s, %s; want %v", name, group, unit, want)
		}
	}
}
