import type { CronJobInfo } from '@/api'
import { ageColumn, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { ageToSeconds, formatDateTime, formatNumber } from '@/lib/format'
import { phaseTone } from '@/lib/status'
import { cn } from '@/lib/utils'

/* How a cron job is listed, shared by every table of cron jobs. */

export const CRON_JOB_NOUN = { one: 'cron job', other: 'cron jobs' }
export const cronJobKey = (cronJob: CronJobInfo) => `${cronJob.namespace}/${cronJob.name}`
export const cronJobRowLabel = (cronJob: CronJobInfo) => `Open details for cron job ${cronJob.name}`

/** Whether the schedule is running. Suspended is a choice someone made, so it reads as inactive, not as a fault. */
export const cronJobState = (cronJob: CronJobInfo) => (cronJob.suspend ? 'Suspended' : 'Active')

export const cronJobSearchText = (cronJob: CronJobInfo) =>
    `${cronJob.name} ${cronJob.namespace} ${cronJob.schedule} ${cronJob.timeZone ?? ''} ${cronJobState(cronJob)}`

/** Seconds since the last run. A cron job that has never run sorts after every one that has. */
function secondsSinceLastRun(cronJob: CronJobInfo): number {
    return /\d/.test(cronJob.lastScheduleTime ?? '') ? ageToSeconds(cronJob.lastScheduleTime) : Number.MAX_SAFE_INTEGER
}

export const cronJobColumns: Column<CronJobInfo>[] = [
    nameColumn<CronJobInfo>(),
    {
        key: 'schedule',
        header: 'Schedule',
        width: '12rem',
        hideBelow: 'md',
        className: 'font-mono text-[0.8125rem]',
        title: (cronJob) => (cronJob.timeZone ? `${cronJob.schedule} (${cronJob.timeZone})` : cronJob.schedule),
        render: (cronJob) => <TextOrDash value={cronJob.schedule} />,
    },
    {
        key: 'state',
        header: 'State',
        width: '8rem',
        sortable: true,
        sortingFn: (a, b) => Number(a.suspend) - Number(b.suspend),
        render: (cronJob) => {
            const state = cronJobState(cronJob)
            return <StatusDot tone={phaseTone(state)} label={state} />
        },
    },
    {
        key: 'active',
        header: 'Active jobs',
        width: '8rem',
        align: 'right',
        sortable: true,
        hideBelow: 'lg',
        render: (cronJob) => (
            <span className={cn('tabular-nums', cronJob.active > 0 ? 'font-medium' : 'text-muted-foreground')}>
                {formatNumber(cronJob.active)}
            </span>
        ),
    },
    {
        key: 'lastScheduleTime',
        header: 'Last run',
        width: '7rem',
        sortable: true,
        sortingFn: (a, b) => secondsSinceLastRun(a) - secondsSinceLastRun(b),
        hideBelow: 'lg',
        className: 'text-muted-foreground',
        title: (cronJob) => formatDateTime(cronJob.lastScheduledAt) || cronJob.lastScheduleTime,
        render: (cronJob) => <TextOrDash value={cronJob.lastScheduleTime} />,
    },
    ageColumn<CronJobInfo>(),
]

// With Namespace added, the number of active jobs waits for the widest table so the name stays readable.
export const cronJobColumnsAllNamespaces = withNamespaceColumn(
    cronJobColumns.map((column): Column<CronJobInfo> => (column.key === 'active' ? { ...column, hideBelow: 'xl' } : column)),
)
