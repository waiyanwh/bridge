package k8s

import (
	"context"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestCronJobToInfo(t *testing.T) {
	// A zone other than UTC: the timestamps must not depend on the machine's.
	scheduled := time.Now().Add(-2 * time.Hour).In(time.FixedZone("test", 7*3600)).Truncate(time.Second)
	succeeded := scheduled.Add(time.Minute)
	tests := []struct {
		name string
		cj   batchv1.CronJob
		want CronJobInfo
	}{
		{name: "empty", want: CronJobInfo{LastScheduleTime: "Never"}},
		{
			name: "full",
			cj: batchv1.CronJob{
				ObjectMeta: meta("shop", "report"),
				Spec: batchv1.CronJobSpec{
					Schedule: "0 9 * * 1", TimeZone: ptr("Asia/Singapore"), Suspend: ptr(true),
					ConcurrencyPolicy:          batchv1.ForbidConcurrent,
					StartingDeadlineSeconds:    ptr(int64(0)),
					SuccessfulJobsHistoryLimit: ptr(int32(3)), FailedJobsHistoryLimit: ptr(int32(0)),
				},
				Status: batchv1.CronJobStatus{
					Active:           []corev1.ObjectReference{{Name: "report-1"}, {Name: "report-2"}},
					LastScheduleTime: ptr(metav1.NewTime(scheduled)), LastSuccessfulTime: ptr(metav1.NewTime(succeeded)),
				},
			},
			want: CronJobInfo{
				Name: "report", Namespace: "shop", Schedule: "0 9 * * 1", TimeZone: "Asia/Singapore", Suspend: true, Active: 2,
				LastScheduleTime:  "2h ago",
				LastScheduledAt:   scheduled.UTC().Format("2006-01-02T15:04:05") + "Z",
				LastSuccessfulAt:  succeeded.UTC().Format("2006-01-02T15:04:05") + "Z",
				ConcurrencyPolicy: "Forbid", StartingDeadlineSeconds: ptr(int64(0)),
				SuccessfulJobsHistoryLimit: ptr(int32(3)), FailedJobsHistoryLimit: ptr(int32(0)),
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := cronJobToInfo(&tt.cj)
			got.Age = ""
			wantEqual(t, got, tt.want)
		})
	}
}

func TestListCronJobsIsNamespaced(t *testing.T) {
	clientset := fake.NewSimpleClientset(&batchv1.CronJob{ObjectMeta: meta("shop", "a")}, &batchv1.CronJob{ObjectMeta: meta("other", "b")})
	for namespace, want := range map[string]int{"shop": 1, "": 2, "none": 0} {
		got, err := ListCronJobs(context.Background(), clientset, namespace)
		if err != nil || got == nil || len(got) != want {
			t.Errorf("namespace %q: got %v, %v, want %d cron jobs", namespace, got, err, want)
		}
	}
}
