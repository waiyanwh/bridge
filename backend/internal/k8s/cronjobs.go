package k8s

import (
	"context"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// CronJobInfo represents a CronJob
type CronJobInfo struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Schedule  string `json:"schedule"`
	// LastScheduleTime is an age as text, "5m ago" or "Never".
	LastScheduleTime string `json:"lastScheduleTime"`
	Suspend          bool   `json:"suspend"`
	// Active is the number of jobs running now.
	Active int    `json:"active"`
	Age    string `json:"age"`

	// TimeZone is absent when the spec sets none. The schedule then follows the
	// time zone of the cluster's controller manager.
	TimeZone string `json:"timeZone,omitempty"`
	// LastScheduledAt and LastSuccessfulAt are RFC 3339 timestamps in UTC,
	// absent when there was no such run.
	LastScheduledAt   string `json:"lastScheduledAt,omitempty"`
	LastSuccessfulAt  string `json:"lastSuccessfulAt,omitempty"`
	ConcurrencyPolicy string `json:"concurrencyPolicy,omitempty"`
	// These are pointers because zero has a meaning of its own.
	StartingDeadlineSeconds    *int64 `json:"startingDeadlineSeconds,omitempty"`
	SuccessfulJobsHistoryLimit *int32 `json:"successfulJobsHistoryLimit,omitempty"`
	FailedJobsHistoryLimit     *int32 `json:"failedJobsHistoryLimit,omitempty"`
}

// ListCronJobs lists the cron jobs of a namespace, or of all with "".
func ListCronJobs(ctx context.Context, clientset kubernetes.Interface, namespace string) ([]CronJobInfo, error) {
	list, err := clientset.BatchV1().CronJobs(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	result := make([]CronJobInfo, 0, len(list.Items))
	for i := range list.Items {
		result = append(result, cronJobToInfo(&list.Items[i]))
	}
	return result, nil
}

func cronJobToInfo(cj *batchv1.CronJob) CronJobInfo {
	lastSchedule := "Never"
	if cj.Status.LastScheduleTime != nil {
		lastSchedule = formatAge(cj.Status.LastScheduleTime.Time) + " ago"
	}
	return CronJobInfo{
		Name:                       cj.Name,
		Namespace:                  cj.Namespace,
		Schedule:                   cj.Spec.Schedule,
		LastScheduleTime:           lastSchedule,
		Suspend:                    deref(cj.Spec.Suspend),
		Active:                     len(cj.Status.Active),
		Age:                        formatAge(cj.CreationTimestamp.Time),
		TimeZone:                   deref(cj.Spec.TimeZone),
		LastScheduledAt:            timestamp(cj.Status.LastScheduleTime),
		LastSuccessfulAt:           timestamp(cj.Status.LastSuccessfulTime),
		ConcurrencyPolicy:          string(cj.Spec.ConcurrencyPolicy),
		StartingDeadlineSeconds:    cj.Spec.StartingDeadlineSeconds,
		SuccessfulJobsHistoryLimit: cj.Spec.SuccessfulJobsHistoryLimit,
		FailedJobsHistoryLimit:     cj.Spec.FailedJobsHistoryLimit,
	}
}

// timestamp formats t as RFC 3339 in UTC, or returns "" when it is not set.
func timestamp(t *metav1.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}
