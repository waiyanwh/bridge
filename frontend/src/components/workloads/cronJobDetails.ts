import type { CronJobInfo } from '@/api'
import { formatNumber } from '@/lib/format'

/** What applies when `spec.timeZone` is not set. Some schedules carry a zone of their own, a form Kubernetes no longer supports officially. */
export function missingTimeZoneText(schedule: string): string {
    return /^\s*(CRON_)?TZ=/.test(schedule)
        ? 'Set inside the schedule.'
        : "Not set. The schedule follows the clock of the cluster's controller, which is usually UTC."
}

/** `3 successful, 1 failed`, or `''` when the API sends neither limit. */
export function historyText({ successfulJobsHistoryLimit: successful, failedJobsHistoryLimit: failed }: CronJobInfo): string {
    return [
        successful === undefined ? '' : `${formatNumber(successful)} successful`,
        failed === undefined ? '' : `${formatNumber(failed)} failed`,
    ].filter(Boolean).join(', ')
}
