package k8s

import (
	"context"
	"encoding/json"
	"testing"

	autoscalingv2 "k8s.io/api/autoscaling/v2"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestHPAToInfoEmpty(t *testing.T) {
	got := hpaToInfo(&autoscalingv2.HorizontalPodAutoscaler{})
	got.Age = ""
	wantEqual(t, got, HPAInfo{MinReplicas: 1, Utilization: "-", Metrics: []HPAMetricInfo{}, Conditions: []HPAConditionInfo{}})
}

func TestHPAUtilization(t *testing.T) {
	spec := func(target *int32) autoscalingv2.MetricSpec {
		return autoscalingv2.MetricSpec{Resource: &autoscalingv2.ResourceMetricSource{Name: "cpu", Target: autoscalingv2.MetricTarget{AverageUtilization: target}}}
	}
	status := func(current *int32) autoscalingv2.MetricStatus {
		return autoscalingv2.MetricStatus{Resource: &autoscalingv2.ResourceMetricStatus{Name: "cpu", Current: autoscalingv2.MetricValueStatus{AverageUtilization: current}}}
	}
	tests := []struct {
		name    string
		metrics []autoscalingv2.MetricSpec
		current []autoscalingv2.MetricStatus
		want    string
	}{
		{"no reading", []autoscalingv2.MetricSpec{spec(ptr(int32(80)))}, nil, "-"},
		{"reading and target", []autoscalingv2.MetricSpec{spec(ptr(int32(80)))}, []autoscalingv2.MetricStatus{{}, status(ptr(int32(45)))}, "45% / 80%"},
		{"no percentage target", []autoscalingv2.MetricSpec{spec(nil)}, []autoscalingv2.MetricStatus{status(ptr(int32(45)))}, "45%"},
		{"reading without percentage", nil, []autoscalingv2.MetricStatus{status(nil)}, "-"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			hpa := &autoscalingv2.HorizontalPodAutoscaler{}
			hpa.Spec.Metrics, hpa.Status.CurrentMetrics = tt.metrics, tt.current
			if got := hpaUtilization(hpa); got != tt.want {
				t.Errorf("got %q, want %q", got, tt.want)
			}
		})
	}
}

func TestHPAMetric(t *testing.T) {
	quantity := func(s string) *resource.Quantity { return ptr(resource.MustParse(s)) }
	queue := func(name string) autoscalingv2.MetricIdentifier {
		return autoscalingv2.MetricIdentifier{Name: "queue_depth", Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"queue": name}}}
	}
	ingress := autoscalingv2.CrossVersionObjectReference{APIVersion: "networking.k8s.io/v1", Kind: "Ingress", Name: "web"}
	// Out of order and with an unread entry, so a match by position would fail.
	current := []autoscalingv2.MetricStatus{
		{},
		{Type: autoscalingv2.ExternalMetricSourceType, External: &autoscalingv2.ExternalMetricStatus{Metric: queue("b"), Current: autoscalingv2.MetricValueStatus{AverageValue: quantity("7")}}},
		{Type: autoscalingv2.ExternalMetricSourceType, External: &autoscalingv2.ExternalMetricStatus{Metric: queue("a"), Current: autoscalingv2.MetricValueStatus{AverageValue: quantity("3")}}},
		{Type: autoscalingv2.ObjectMetricSourceType, Object: &autoscalingv2.ObjectMetricStatus{Metric: autoscalingv2.MetricIdentifier{Name: "rps"}, DescribedObject: ingress, Current: autoscalingv2.MetricValueStatus{Value: quantity("1500")}}},
		{Type: autoscalingv2.PodsMetricSourceType, Pods: &autoscalingv2.PodsMetricStatus{Metric: autoscalingv2.MetricIdentifier{Name: "in_flight"}, Current: autoscalingv2.MetricValueStatus{AverageValue: quantity("500m")}}},
		{Type: autoscalingv2.ContainerResourceMetricSourceType, ContainerResource: &autoscalingv2.ContainerResourceMetricStatus{Name: "cpu", Container: "app", Current: autoscalingv2.MetricValueStatus{AverageUtilization: ptr(int32(61)), AverageValue: quantity("61m")}}},
		{Type: autoscalingv2.ResourceMetricSourceType, Resource: &autoscalingv2.ResourceMetricStatus{Name: "memory"}},
	}
	utilization := autoscalingv2.MetricTarget{Type: autoscalingv2.UtilizationMetricType, AverageUtilization: ptr(int32(70))}
	utilizationInfo := HPAMetricTarget{Type: "Utilization", HPAMetricValue: HPAMetricValue{AverageUtilization: ptr(int32(70))}}

	tests := []struct {
		name string
		spec autoscalingv2.MetricSpec
		want HPAMetricInfo
	}{
		{"unknown source", autoscalingv2.MetricSpec{Type: "New"}, HPAMetricInfo{Type: "New"}},
		{
			"resource with an empty reading",
			autoscalingv2.MetricSpec{Type: "Resource", Resource: &autoscalingv2.ResourceMetricSource{Name: "memory", Target: utilization}},
			HPAMetricInfo{Type: "Resource", Name: "memory", Target: utilizationInfo},
		},
		{
			"resource without a reading",
			autoscalingv2.MetricSpec{Type: "Resource", Resource: &autoscalingv2.ResourceMetricSource{Name: "cpu", Target: utilization}},
			HPAMetricInfo{Type: "Resource", Name: "cpu", Target: utilizationInfo},
		},
		{
			"container resource",
			autoscalingv2.MetricSpec{Type: "ContainerResource", ContainerResource: &autoscalingv2.ContainerResourceMetricSource{Name: "cpu", Container: "app", Target: utilization}},
			HPAMetricInfo{Type: "ContainerResource", Name: "cpu", Container: "app", Target: utilizationInfo, Current: &HPAMetricValue{AverageUtilization: ptr(int32(61)), AverageValue: "61m"}},
		},
		{
			"container resource of another container",
			autoscalingv2.MetricSpec{Type: "ContainerResource", ContainerResource: &autoscalingv2.ContainerResourceMetricSource{Name: "cpu", Container: "proxy", Target: utilization}},
			HPAMetricInfo{Type: "ContainerResource", Name: "cpu", Container: "proxy", Target: utilizationInfo},
		},
		{
			"pods",
			autoscalingv2.MetricSpec{Type: "Pods", Pods: &autoscalingv2.PodsMetricSource{Metric: autoscalingv2.MetricIdentifier{Name: "in_flight"}, Target: autoscalingv2.MetricTarget{Type: "AverageValue", AverageValue: quantity("2")}}},
			HPAMetricInfo{Type: "Pods", Name: "in_flight", Target: HPAMetricTarget{Type: "AverageValue", HPAMetricValue: HPAMetricValue{AverageValue: "2"}}, Current: &HPAMetricValue{AverageValue: "500m"}},
		},
		{
			"object",
			autoscalingv2.MetricSpec{Type: "Object", Object: &autoscalingv2.ObjectMetricSource{Metric: autoscalingv2.MetricIdentifier{Name: "rps"}, DescribedObject: ingress, Target: autoscalingv2.MetricTarget{Type: "Value", Value: quantity("2k")}}},
			HPAMetricInfo{Type: "Object", Name: "rps", Object: "Ingress/web", Target: HPAMetricTarget{Type: "Value", HPAMetricValue: HPAMetricValue{Value: "2k"}}, Current: &HPAMetricValue{Value: "1500"}},
		},
		{
			"external, told apart by its selector",
			autoscalingv2.MetricSpec{Type: "External", External: &autoscalingv2.ExternalMetricSource{Metric: queue("a"), Target: autoscalingv2.MetricTarget{Type: "AverageValue", AverageValue: quantity("30")}}},
			HPAMetricInfo{
				Type: "External", Name: "queue_depth", Selector: &LabelSelectorInfo{MatchLabels: map[string]string{"queue": "a"}},
				Target: HPAMetricTarget{Type: "AverageValue", HPAMetricValue: HPAMetricValue{AverageValue: "30"}}, Current: &HPAMetricValue{AverageValue: "3"},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) { wantEqual(t, hpaMetric(tt.spec, current), tt.want) })
	}
}

// The target's value fields sit next to its type, not in a nested object.
func TestHPAMetricTargetJSON(t *testing.T) {
	body, err := json.Marshal(hpaTarget(autoscalingv2.MetricTarget{Type: "Utilization", AverageUtilization: ptr(int32(70))}))
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"type":"Utilization","averageUtilization":70}`; string(body) != want {
		t.Errorf("got %s, want %s", body, want)
	}
}

func TestHPABehavior(t *testing.T) {
	tests := []struct {
		name     string
		behavior *autoscalingv2.HorizontalPodAutoscalerBehavior
		want     *HPABehaviorInfo
	}{
		{"unset", nil, nil},
		{"empty", &autoscalingv2.HorizontalPodAutoscalerBehavior{}, nil},
		{
			"one direction, zero window",
			&autoscalingv2.HorizontalPodAutoscalerBehavior{ScaleDown: &autoscalingv2.HPAScalingRules{
				StabilizationWindowSeconds: ptr(int32(0)), SelectPolicy: ptr(autoscalingv2.MinChangePolicySelect),
				Policies: []autoscalingv2.HPAScalingPolicy{{Type: "Pods", Value: 2, PeriodSeconds: 60}},
			}},
			&HPABehaviorInfo{ScaleDown: &HPAScalingRules{
				StabilizationWindowSeconds: ptr(int32(0)), SelectPolicy: "Min",
				Policies: []HPAScalingPolicy{{Type: "Pods", Value: 2, PeriodSeconds: 60}},
			}},
		},
		{
			"empty rules",
			&autoscalingv2.HorizontalPodAutoscalerBehavior{ScaleUp: &autoscalingv2.HPAScalingRules{}},
			&HPABehaviorInfo{ScaleUp: &HPAScalingRules{}},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) { wantEqual(t, hpaBehavior(tt.behavior), tt.want) })
	}
}

func TestListHPAs(t *testing.T) {
	clientset := fake.NewSimpleClientset(&autoscalingv2.HorizontalPodAutoscaler{
		ObjectMeta: meta("shop", "web"),
		Spec: autoscalingv2.HorizontalPodAutoscalerSpec{
			ScaleTargetRef: autoscalingv2.CrossVersionObjectReference{Kind: "Deployment", Name: "web"},
			MinReplicas:    ptr(int32(0)), MaxReplicas: 5,
		},
		Status: autoscalingv2.HorizontalPodAutoscalerStatus{
			CurrentReplicas: 2, DesiredReplicas: 3,
			Conditions: []autoscalingv2.HorizontalPodAutoscalerCondition{{Type: "ScalingActive", Status: "False", Reason: "FailedGetResourceMetric", Message: "no metrics"}},
		},
	})
	got, err := ListHPAs(context.Background(), clientset, "shop")
	if err != nil || len(got) != 1 {
		t.Fatalf("got %v, %v", got, err)
	}
	got[0].Age = ""
	wantEqual(t, got[0], HPAInfo{
		Name: "web", Namespace: "shop", TargetKind: "Deployment", TargetRef: "web", MinReplicas: 0, MaxReplicas: 5, CurrentReplicas: 2, DesiredReplicas: 3,
		Utilization: "-", Metrics: []HPAMetricInfo{},
		Conditions: []HPAConditionInfo{{Type: "ScalingActive", Status: "False", Reason: "FailedGetResourceMetric", Message: "no metrics"}},
	})
}
