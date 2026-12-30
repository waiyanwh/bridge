package k8s

import (
	"context"
	"fmt"

	autoscalingv2 "k8s.io/api/autoscaling/v2"
	"k8s.io/apimachinery/pkg/api/equality"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// HPAInfo represents a HorizontalPodAutoscaler
type HPAInfo struct {
	Name            string `json:"name"`
	Namespace       string `json:"namespace"`
	TargetRef       string `json:"targetRef"`
	TargetKind      string `json:"targetKind"`
	MinReplicas     int32  `json:"minReplicas"`
	MaxReplicas     int32  `json:"maxReplicas"`
	CurrentReplicas int32  `json:"currentReplicas"`
	DesiredReplicas int32  `json:"desiredReplicas"`
	// Utilization is the first resource metric that reports a percentage, as
	// text: "45% / 80%", "45%" or "-". Metrics has all of them.
	Utilization string `json:"utilization"`
	Age         string `json:"age"`

	Metrics    []HPAMetricInfo    `json:"metrics"`
	Conditions []HPAConditionInfo `json:"conditions"`
	// Behavior is absent when the spec leaves the scaling speed to Kubernetes.
	Behavior *HPABehaviorInfo `json:"behavior,omitempty"`
}

// HPAMetricInfo is one metric the autoscaler scales on.
type HPAMetricInfo struct {
	// Type is Resource, ContainerResource, Pods, Object or External.
	Type string `json:"type"`
	Name string `json:"name"`
	// Container is set for ContainerResource metrics.
	Container string `json:"container,omitempty"`
	// Object is what an Object metric describes, as "Kind/name".
	Object string `json:"object,omitempty"`
	// Selector narrows a Pods, Object or External metric to some of its series.
	Selector *LabelSelectorInfo `json:"selector,omitempty"`
	Target   HPAMetricTarget    `json:"target"`
	// Current is absent while the autoscaler reports no reading.
	Current *HPAMetricValue `json:"current,omitempty"`
}

// HPAMetricValue holds a reading or a goal; quantities are in Kubernetes
// notation ("500m", "2Gi").
type HPAMetricValue struct {
	Value              string `json:"value,omitempty"`
	AverageValue       string `json:"averageValue,omitempty"`
	AverageUtilization *int32 `json:"averageUtilization,omitempty"`
}

// HPAMetricTarget is the goal of a metric.
type HPAMetricTarget struct {
	// Type is Utilization, Value or AverageValue and says which field counts.
	Type string `json:"type"`
	HPAMetricValue
}

// HPAConditionInfo is one condition of the autoscaler.
type HPAConditionInfo struct {
	Type    string `json:"type"`
	Status  string `json:"status"`
	Reason  string `json:"reason,omitempty"`
	Message string `json:"message,omitempty"`
}

// HPABehaviorInfo limits how fast the autoscaler acts in each direction.
type HPABehaviorInfo struct {
	ScaleUp   *HPAScalingRules `json:"scaleUp,omitempty"`
	ScaleDown *HPAScalingRules `json:"scaleDown,omitempty"`
}

// HPAScalingRules are the limits for one direction.
type HPAScalingRules struct {
	// StabilizationWindowSeconds is a pointer because zero means "at once".
	StabilizationWindowSeconds *int32 `json:"stabilizationWindowSeconds,omitempty"`
	// SelectPolicy is Max, Min or Disabled.
	SelectPolicy string             `json:"selectPolicy,omitempty"`
	Policies     []HPAScalingPolicy `json:"policies,omitempty"`
}

// HPAScalingPolicy allows a change of Value pods or percent per period.
type HPAScalingPolicy struct {
	// Type is Pods or Percent.
	Type          string `json:"type"`
	Value         int32  `json:"value"`
	PeriodSeconds int32  `json:"periodSeconds"`
}

// ListHPAs lists the autoscalers of a namespace, or of all with "".
func ListHPAs(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]HPAInfo, error) {
	list, err := clientset.AutoscalingV2().HorizontalPodAutoscalers(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	result := make([]HPAInfo, 0, len(list.Items))
	for i := range list.Items {
		result = append(result, hpaToInfo(&list.Items[i]))
	}
	return result, nil
}

func hpaToInfo(hpa *autoscalingv2.HorizontalPodAutoscaler) HPAInfo {
	minReplicas := int32(1)
	if hpa.Spec.MinReplicas != nil {
		minReplicas = *hpa.Spec.MinReplicas
	}

	metrics := make([]HPAMetricInfo, 0, len(hpa.Spec.Metrics))
	for _, spec := range hpa.Spec.Metrics {
		metrics = append(metrics, hpaMetric(spec, hpa.Status.CurrentMetrics))
	}

	conditions := make([]HPAConditionInfo, 0, len(hpa.Status.Conditions))
	for _, condition := range hpa.Status.Conditions {
		conditions = append(conditions, HPAConditionInfo{
			Type:    string(condition.Type),
			Status:  string(condition.Status),
			Reason:  condition.Reason,
			Message: condition.Message,
		})
	}

	return HPAInfo{
		Name:            hpa.Name,
		Namespace:       hpa.Namespace,
		TargetRef:       hpa.Spec.ScaleTargetRef.Name,
		TargetKind:      hpa.Spec.ScaleTargetRef.Kind,
		MinReplicas:     minReplicas,
		MaxReplicas:     hpa.Spec.MaxReplicas,
		CurrentReplicas: hpa.Status.CurrentReplicas,
		DesiredReplicas: hpa.Status.DesiredReplicas,
		Utilization:     hpaUtilization(hpa),
		Age:             formatAge(hpa.CreationTimestamp.Time),
		Metrics:         metrics,
		Conditions:      conditions,
		Behavior:        hpaBehavior(hpa.Spec.Behavior),
	}
}

// hpaUtilization is the text in HPAInfo.Utilization.
func hpaUtilization(hpa *autoscalingv2.HorizontalPodAutoscaler) string {
	for _, status := range hpa.Status.CurrentMetrics {
		if status.Resource == nil || status.Resource.Current.AverageUtilization == nil {
			continue
		}
		current := *status.Resource.Current.AverageUtilization
		for _, spec := range hpa.Spec.Metrics {
			if spec.Resource != nil && spec.Resource.Name == status.Resource.Name && spec.Resource.Target.AverageUtilization != nil {
				return fmt.Sprintf("%d%% / %d%%", current, *spec.Resource.Target.AverageUtilization)
			}
		}
		return fmt.Sprintf("%d%%", current)
	}
	return "-"
}

// hpaMetric describes a metric of the spec, with the reading the status has for
// it. The status is searched by identity, not by position: a metric that could
// not be read leaves an empty entry or none.
func hpaMetric(spec autoscalingv2.MetricSpec, current []autoscalingv2.MetricStatus) HPAMetricInfo {
	info := HPAMetricInfo{Type: string(spec.Type)}
	var matches func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus

	switch {
	case spec.Resource != nil:
		info.Name = string(spec.Resource.Name)
		info.Target = hpaTarget(spec.Resource.Target)
		matches = func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus {
			if s := status.Resource; s != nil && s.Name == spec.Resource.Name {
				return &s.Current
			}
			return nil
		}
	case spec.ContainerResource != nil:
		info.Name = string(spec.ContainerResource.Name)
		info.Container = spec.ContainerResource.Container
		info.Target = hpaTarget(spec.ContainerResource.Target)
		matches = func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus {
			if s := status.ContainerResource; s != nil && s.Name == spec.ContainerResource.Name && s.Container == spec.ContainerResource.Container {
				return &s.Current
			}
			return nil
		}
	case spec.Pods != nil:
		info.Name = spec.Pods.Metric.Name
		info.Selector = labelSelectorInfo(spec.Pods.Metric.Selector)
		info.Target = hpaTarget(spec.Pods.Target)
		matches = func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus {
			if s := status.Pods; s != nil && equality.Semantic.DeepEqual(s.Metric, spec.Pods.Metric) {
				return &s.Current
			}
			return nil
		}
	case spec.Object != nil:
		info.Name = spec.Object.Metric.Name
		info.Selector = labelSelectorInfo(spec.Object.Metric.Selector)
		info.Object = spec.Object.DescribedObject.Kind + "/" + spec.Object.DescribedObject.Name
		info.Target = hpaTarget(spec.Object.Target)
		matches = func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus {
			if s := status.Object; s != nil && equality.Semantic.DeepEqual(s.Metric, spec.Object.Metric) &&
				s.DescribedObject.Kind == spec.Object.DescribedObject.Kind && s.DescribedObject.Name == spec.Object.DescribedObject.Name {
				return &s.Current
			}
			return nil
		}
	case spec.External != nil:
		info.Name = spec.External.Metric.Name
		info.Selector = labelSelectorInfo(spec.External.Metric.Selector)
		info.Target = hpaTarget(spec.External.Target)
		matches = func(status autoscalingv2.MetricStatus) *autoscalingv2.MetricValueStatus {
			if s := status.External; s != nil && equality.Semantic.DeepEqual(s.Metric, spec.External.Metric) {
				return &s.Current
			}
			return nil
		}
	default:
		return info
	}

	for _, status := range current {
		if value := matches(status); value != nil {
			info.Current = hpaReading(value)
			break
		}
	}
	return info
}

func hpaTarget(target autoscalingv2.MetricTarget) HPAMetricTarget {
	return HPAMetricTarget{
		Type: string(target.Type),
		HPAMetricValue: HPAMetricValue{
			Value:              quantityText(target.Value),
			AverageValue:       quantityText(target.AverageValue),
			AverageUtilization: target.AverageUtilization,
		},
	}
}

// hpaReading returns nil for a status entry without any value.
func hpaReading(status *autoscalingv2.MetricValueStatus) *HPAMetricValue {
	if status.Value == nil && status.AverageValue == nil && status.AverageUtilization == nil {
		return nil
	}
	return &HPAMetricValue{
		Value:              quantityText(status.Value),
		AverageValue:       quantityText(status.AverageValue),
		AverageUtilization: status.AverageUtilization,
	}
}

func hpaBehavior(behavior *autoscalingv2.HorizontalPodAutoscalerBehavior) *HPABehaviorInfo {
	if behavior == nil || (behavior.ScaleUp == nil && behavior.ScaleDown == nil) {
		return nil
	}
	return &HPABehaviorInfo{
		ScaleUp:   hpaScalingRules(behavior.ScaleUp),
		ScaleDown: hpaScalingRules(behavior.ScaleDown),
	}
}

func hpaScalingRules(rules *autoscalingv2.HPAScalingRules) *HPAScalingRules {
	if rules == nil {
		return nil
	}
	info := &HPAScalingRules{
		StabilizationWindowSeconds: rules.StabilizationWindowSeconds,
		SelectPolicy:               string(deref(rules.SelectPolicy)),
	}
	for _, policy := range rules.Policies {
		info.Policies = append(info.Policies, HPAScalingPolicy{
			Type:          string(policy.Type),
			Value:         policy.Value,
			PeriodSeconds: policy.PeriodSeconds,
		})
	}
	return info
}

func quantityText(quantity *resource.Quantity) string {
	if quantity == nil {
		return ""
	}
	return quantity.String()
}
