package k8s

import (
	"context"
	"fmt"
	"slices"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// The types in this file and in cluster_reads.go that the HTTP API has too keep
// its JSON field names; internal/mcp has a test that compares them.

// Kinds of workloads.
const (
	WorkloadDeployment  = "deployment"
	WorkloadStatefulSet = "statefulset"
	WorkloadDaemonSet   = "daemonset"
	WorkloadJob         = "job"
	WorkloadCronJob     = "cronjob"
)

// WorkloadKinds lists the kinds of workloads.
func WorkloadKinds() []string {
	return []string{WorkloadDeployment, WorkloadStatefulSet, WorkloadDaemonSet, WorkloadJob, WorkloadCronJob}
}

// DeploymentInfo represents a Deployment
type DeploymentInfo struct {
	Name         string            `json:"name"`
	Namespace    string            `json:"namespace"`
	Replicas     string            `json:"replicas"` // "ready/desired"
	ReadyCount   int32             `json:"readyCount"`
	DesiredCount int32             `json:"desiredCount"`
	Images       []string          `json:"images"`
	Age          string            `json:"age"`
	Selector     map[string]string `json:"selector,omitempty"`
}

// StatefulSetInfo represents a StatefulSet
type StatefulSetInfo struct {
	Name         string            `json:"name"`
	Namespace    string            `json:"namespace"`
	Replicas     string            `json:"replicas"` // "ready/desired"
	ReadyCount   int32             `json:"readyCount"`
	DesiredCount int32             `json:"desiredCount"`
	Images       []string          `json:"images"`
	Age          string            `json:"age"`
	Selector     map[string]string `json:"selector,omitempty"`
}

// DaemonSetInfo represents a DaemonSet
type DaemonSetInfo struct {
	Name         string            `json:"name"`
	Namespace    string            `json:"namespace"`
	Desired      int32             `json:"desired"`
	Current      int32             `json:"current"`
	Ready        int32             `json:"ready"`
	Available    int32             `json:"available"`
	Images       []string          `json:"images"`
	Age          string            `json:"age"`
	Selector     map[string]string `json:"selector,omitempty"`
	NodeSelector map[string]string `json:"nodeSelector,omitempty"`
}

// JobInfo represents a Job
type JobInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	// Status is "Complete", "Failed", "Suspended", "Running" or "Pending".
	Status      string `json:"status"`
	Completions string `json:"completions"` // "succeeded/wanted"
	Active      int32  `json:"active"`
	Succeeded   int32  `json:"succeeded"`
	Failed      int32  `json:"failed"`
	// StartedAt and CompletedAt are RFC 3339 timestamps in UTC.
	StartedAt   string   `json:"startedAt,omitempty"`
	CompletedAt string   `json:"completedAt,omitempty"`
	CronJob     string   `json:"cronJob,omitempty"`
	Images      []string `json:"images"`
	Age         string   `json:"age"`
}

// WorkloadList is the workloads of a namespace by kind. A kind that was not
// asked for or could not be listed is absent; Availability names the latter.
type WorkloadList struct {
	Deployments  []DeploymentInfo  `json:"deployments,omitzero"`
	StatefulSets []StatefulSetInfo `json:"statefulSets,omitzero"`
	DaemonSets   []DaemonSetInfo   `json:"daemonSets,omitzero"`
	Jobs         []JobInfo         `json:"jobs,omitzero"`
	CronJobs     []CronJobInfo     `json:"cronJobs,omitzero"`

	Availability
}

// WorkloadDetail is one workload with what belongs to it.
type WorkloadDetail struct {
	Kind string `json:"kind"`
	// Workload is the entry the kind has in a WorkloadList.
	Workload   any             `json:"workload"`
	Conditions []NodeCondition `json:"conditions"`
	// Pods are the pods the workload selects; absent for a cron job.
	Pods []PodInfo `json:"pods,omitzero"`
	// Jobs are the jobs a cron job started, the newest first.
	Jobs []JobInfo `json:"jobs,omitzero"`

	Availability
}

// ListWorkloads lists the workloads of the given kinds, or of every kind, in a
// namespace or in all of them (""). It fails when no kind could be listed.
func ListWorkloads(ctx context.Context, clientset kubernetes.Interface, namespace string, kinds ...string) (*WorkloadList, error) {
	if len(kinds) == 0 {
		kinds = WorkloadKinds()
	}
	list, all := &WorkloadList{}, metav1.ListOptions{}
	readers := map[string]func(ctx context.Context) error{
		WorkloadDeployment: func(ctx context.Context) error {
			items, err := clientset.AppsV1().Deployments(namespace).List(ctx, all)
			if err == nil {
				list.Deployments = convertAll(items.Items, deploymentToInfo)
			}
			return err
		},
		WorkloadStatefulSet: func(ctx context.Context) error {
			items, err := clientset.AppsV1().StatefulSets(namespace).List(ctx, all)
			if err == nil {
				list.StatefulSets = convertAll(items.Items, statefulSetToInfo)
			}
			return err
		},
		WorkloadDaemonSet: func(ctx context.Context) error {
			items, err := clientset.AppsV1().DaemonSets(namespace).List(ctx, all)
			if err == nil {
				list.DaemonSets = convertAll(items.Items, daemonSetToInfo)
			}
			return err
		},
		WorkloadJob: func(ctx context.Context) error {
			items, err := clientset.BatchV1().Jobs(namespace).List(ctx, all)
			if err == nil {
				list.Jobs = convertAll(items.Items, jobToInfo)
			}
			return err
		},
		WorkloadCronJob: func(ctx context.Context) (err error) {
			cronJobs, err := ListCronJobs(ctx, clientset, namespace)
			if err == nil {
				list.CronJobs = cronJobs
			}
			return err
		},
	}

	var lookups []lookup
	for _, kind := range kinds {
		read, ok := readers[kind]
		if !ok {
			return nil, fmt.Errorf("unknown kind of workload %q", kind)
		}
		lookups = append(lookups, lookup{kind, read})
	}
	var err error
	list.Availability, err = runAvailable(ctx, lookups)
	return list, err
}

// runAvailable runs the lookups. It fails with the first error when none of them
// succeeded, and reports the others as unavailable otherwise.
func runAvailable(ctx context.Context, lookups []lookup) (Availability, error) {
	errs := runLookups(ctx, lookups...)
	if !slices.Contains(errs, nil) {
		return Availability{}, errs[0]
	}
	// Whatever a lookup that was interrupted would have found is not "forbidden"
	// or "missing": the whole answer is incomplete.
	if err := ctx.Err(); err != nil {
		return Availability{}, err
	}
	return availabilityOf(lookups, errs), nil
}

func convertAll[T, I any](items []T, convert func(*T) I) []I {
	result := make([]I, 0, len(items))
	for i := range items {
		result = append(result, convert(&items[i]))
	}
	return result
}

// GetWorkload returns one workload with its conditions and its pods, or its jobs
// for a cron job. Those are left out, and reported in Availability, when they
// cannot be listed.
func GetWorkload(ctx context.Context, clientset kubernetes.Interface, namespace, kind, name string) (*WorkloadDetail, error) {
	detail := &WorkloadDetail{Kind: kind, Conditions: []NodeCondition{}}
	condition := func(conditionType, status, reason, message string) {
		detail.Conditions = append(detail.Conditions, NodeCondition{Type: conditionType, Status: status, Reason: reason, Message: message})
	}
	var selector *metav1.LabelSelector

	switch kind {
	case WorkloadDeployment:
		d, err := clientset.AppsV1().Deployments(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		detail.Workload, selector = deploymentToInfo(d), d.Spec.Selector
		for _, c := range d.Status.Conditions {
			condition(string(c.Type), string(c.Status), c.Reason, c.Message)
		}
	case WorkloadStatefulSet:
		s, err := clientset.AppsV1().StatefulSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		detail.Workload, selector = statefulSetToInfo(s), s.Spec.Selector
		for _, c := range s.Status.Conditions {
			condition(string(c.Type), string(c.Status), c.Reason, c.Message)
		}
	case WorkloadDaemonSet:
		ds, err := clientset.AppsV1().DaemonSets(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		detail.Workload, selector = daemonSetToInfo(ds), ds.Spec.Selector
		for _, c := range ds.Status.Conditions {
			condition(string(c.Type), string(c.Status), c.Reason, c.Message)
		}
	case WorkloadJob:
		j, err := clientset.BatchV1().Jobs(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		detail.Workload, selector = jobToInfo(j), j.Spec.Selector
		for _, c := range j.Status.Conditions {
			condition(string(c.Type), string(c.Status), c.Reason, c.Message)
		}
	case WorkloadCronJob:
		cj, err := clientset.BatchV1().CronJobs(namespace).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return nil, err
		}
		detail.Workload = cronJobToInfo(cj)
		detail.addRelated(ctx, "jobs", func(ctx context.Context) error {
			jobs, err := clientset.BatchV1().Jobs(namespace).List(ctx, metav1.ListOptions{})
			if err != nil {
				return err
			}
			own := slices.DeleteFunc(jobs.Items, func(job batchv1.Job) bool { return cronJobOf(&job) != name })
			slices.SortStableFunc(own, func(a, b batchv1.Job) int {
				return b.CreationTimestamp.Compare(a.CreationTimestamp.Time)
			})
			detail.Jobs = convertAll(own, jobToInfo)
			return nil
		})
		return detail, ctx.Err()
	default:
		return nil, fmt.Errorf("unknown kind of workload %q", kind)
	}

	detail.addRelated(ctx, "pods", func(ctx context.Context) error {
		labels, err := workloadSelector(selector)
		if err != nil {
			return err
		}
		detail.Pods, err = ListPodInfos(ctx, clientset, namespace, labels)
		return err
	})
	return detail, ctx.Err()
}

func (d *WorkloadDetail) addRelated(ctx context.Context, kind string, read func(ctx context.Context) error) {
	lookups := []lookup{{kind, read}}
	d.Availability = availabilityOf(lookups, runLookups(ctx, lookups...))
}

// ListPodInfos lists the pods of a namespace, or of all namespaces with "",
// that match a label selector ("" for every pod).
func ListPodInfos(ctx context.Context, clientset kubernetes.Interface, namespace, selector string) ([]PodInfo, error) {
	pods, err := ListPodsBySelector(ctx, clientset, namespace, selector)
	if err != nil {
		return nil, err
	}
	return convertAll(pods, podToPodInfo), nil
}

func containerImages(spec *corev1.PodSpec) []string {
	return convertAll(spec.Containers, func(c *corev1.Container) string { return c.Image })
}

func selectorLabels(selector *metav1.LabelSelector) map[string]string {
	if selector == nil {
		return nil
	}
	return selector.MatchLabels
}

func deploymentToInfo(d *appsv1.Deployment) DeploymentInfo {
	return DeploymentInfo{
		Name:         d.Name,
		Namespace:    d.Namespace,
		Replicas:     fmt.Sprintf("%d/%d", d.Status.ReadyReplicas, deref(d.Spec.Replicas)),
		ReadyCount:   d.Status.ReadyReplicas,
		DesiredCount: deref(d.Spec.Replicas),
		Images:       containerImages(&d.Spec.Template.Spec),
		Age:          formatAge(d.CreationTimestamp.Time),
		Selector:     selectorLabels(d.Spec.Selector),
	}
}

func statefulSetToInfo(s *appsv1.StatefulSet) StatefulSetInfo {
	return StatefulSetInfo{
		Name:         s.Name,
		Namespace:    s.Namespace,
		Replicas:     fmt.Sprintf("%d/%d", s.Status.ReadyReplicas, deref(s.Spec.Replicas)),
		ReadyCount:   s.Status.ReadyReplicas,
		DesiredCount: deref(s.Spec.Replicas),
		Images:       containerImages(&s.Spec.Template.Spec),
		Age:          formatAge(s.CreationTimestamp.Time),
		Selector:     selectorLabels(s.Spec.Selector),
	}
}

func daemonSetToInfo(ds *appsv1.DaemonSet) DaemonSetInfo {
	return DaemonSetInfo{
		Name:         ds.Name,
		Namespace:    ds.Namespace,
		Desired:      ds.Status.DesiredNumberScheduled,
		Current:      ds.Status.CurrentNumberScheduled,
		Ready:        ds.Status.NumberReady,
		Available:    ds.Status.NumberAvailable,
		Images:       containerImages(&ds.Spec.Template.Spec),
		Age:          formatAge(ds.CreationTimestamp.Time),
		Selector:     selectorLabels(ds.Spec.Selector),
		NodeSelector: ds.Spec.Template.Spec.NodeSelector,
	}
}

func cronJobOf(job *batchv1.Job) string {
	for _, owner := range job.OwnerReferences {
		if owner.Kind == "CronJob" {
			return owner.Name
		}
	}
	return ""
}

func jobToInfo(job *batchv1.Job) JobInfo {
	status := "Pending"
	switch {
	case deref(job.Spec.Suspend):
		status = "Suspended"
	case job.Status.Active > 0:
		status = "Running"
	}
	for _, c := range job.Status.Conditions {
		if c.Status == corev1.ConditionTrue && (c.Type == batchv1.JobComplete || c.Type == batchv1.JobFailed) {
			status = string(c.Type)
		}
	}
	// A job without a number of completions is done when any pod succeeds.
	wanted := int32(1)
	if job.Spec.Completions != nil {
		wanted = *job.Spec.Completions
	}
	return JobInfo{
		Name:        job.Name,
		Namespace:   job.Namespace,
		Status:      status,
		Completions: fmt.Sprintf("%d/%d", job.Status.Succeeded, wanted),
		Active:      job.Status.Active,
		Succeeded:   job.Status.Succeeded,
		Failed:      job.Status.Failed,
		StartedAt:   timestamp(job.Status.StartTime),
		CompletedAt: timestamp(job.Status.CompletionTime),
		CronJob:     cronJobOf(job),
		Images:      containerImages(&job.Spec.Template.Spec),
		Age:         formatAge(job.CreationTimestamp.Time),
	}
}

// EventInfo represents a Kubernetes Event
type EventInfo struct {
	Type            string `json:"type"`
	Reason          string `json:"reason"`
	ObjectKind      string `json:"objectKind"`
	ObjectName      string `json:"objectName"`
	ObjectNS        string `json:"objectNs"`
	Message         string `json:"message"`
	Count           int32  `json:"count"`
	FirstSeen       string `json:"firstSeen"`
	LastSeen        string `json:"lastSeen"`
	LastSeenAge     string `json:"lastSeenAge"`
	SourceComponent string `json:"sourceComponent"`
}

// EventFilter limits the events of ListEvents. Empty fields do not.
type EventFilter struct {
	ObjectKind   string // as in the event, e.g. "Pod"
	ObjectName   string
	WarningsOnly bool
}

func (f EventFilter) matches(event *corev1.Event) bool {
	return (f.ObjectKind == "" || event.InvolvedObject.Kind == f.ObjectKind) &&
		(f.ObjectName == "" || event.InvolvedObject.Name == f.ObjectName) &&
		(!f.WarningsOnly || event.Type == corev1.EventTypeWarning)
}

func lastSeen(event *corev1.Event) time.Time {
	if event.LastTimestamp.IsZero() {
		return event.EventTime.Time
	}
	return event.LastTimestamp.Time
}

// ListEvents lists the events of a namespace, or of all namespaces with "", the
// newest first.
func ListEvents(ctx context.Context, clientset kubernetes.Interface, namespace string, filter EventFilter) ([]EventInfo, error) {
	eventType := ""
	if filter.WarningsOnly {
		eventType = corev1.EventTypeWarning
	}
	selector := fieldSelector(map[string]string{
		"involvedObject.kind": filter.ObjectKind,
		"involvedObject.name": filter.ObjectName,
		"type":                eventType,
	})
	list, err := clientset.CoreV1().Events(namespace).List(ctx, metav1.ListOptions{FieldSelector: selector})
	if err != nil {
		return nil, err
	}
	events := slices.DeleteFunc(list.Items, func(event corev1.Event) bool { return !filter.matches(&event) })
	slices.SortStableFunc(events, func(a, b corev1.Event) int { return lastSeen(&b).Compare(lastSeen(&a)) })
	return convertAll(events, eventToInfo), nil
}

func eventToInfo(event *corev1.Event) EventInfo {
	firstSeen := event.FirstTimestamp.Time
	if firstSeen.IsZero() {
		firstSeen = event.CreationTimestamp.Time
	}
	info := EventInfo{
		Type:            event.Type,
		Reason:          event.Reason,
		ObjectKind:      event.InvolvedObject.Kind,
		ObjectName:      event.InvolvedObject.Name,
		ObjectNS:        event.InvolvedObject.Namespace,
		Message:         event.Message,
		Count:           event.Count,
		FirstSeen:       formatAge(firstSeen),
		SourceComponent: event.Source.Component,
	}
	if last := lastSeen(event); !last.IsZero() {
		info.LastSeen, info.LastSeenAge = last.Format("2006-01-02 15:04:05"), formatAge(last)
	}
	return info
}
