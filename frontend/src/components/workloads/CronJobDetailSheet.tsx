import { useState } from 'react'
import { CalendarClock, Pause, Play } from 'lucide-react'
import type { CronJobInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { ClusterTarget, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { InlineAlert } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { toast } from '@/components/ui/toast'
import { useSuspendCronJob } from '@/hooks'
import { formatCount, formatDateTime, formatNumber } from '@/lib/format'
import { phaseTone } from '@/lib/status'
import { cronJobState } from './cronJobColumns'
import { historyText, missingTimeZoneText } from './cronJobDetails'

interface CronJobDetailSheetProps {
    cronJob: CronJobInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The cron job has left the list. */
    isGone?: boolean
}

export function CronJobDetailSheet({ cronJob, open, onOpenChange, isGone = false }: CronJobDetailSheetProps) {
    if (!cronJob) return null
    const { name, namespace } = cronJob
    const state = cronJobState(cronJob)

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections>
                    <DetailSection title="Schedule">
                        <DetailList>
                            <DetailItem label="Schedule" mono>{cronJob.schedule}</DetailItem>
                            <DetailItem label="Time zone">
                                {cronJob.timeZone || <span className="text-muted-foreground">{missingTimeZoneText(cronJob.schedule)}</span>}
                            </DetailItem>
                            <DetailItem label="Start deadline">
                                {cronJob.startingDeadlineSeconds !== undefined ? (
                                    <>
                                        {formatCount(cronJob.startingDeadlineSeconds, SECOND_NOUN)}
                                        <Hint>A run that cannot start within this time of its schedule is skipped.</Hint>
                                    </>
                                ) : null}
                            </DetailItem>
                            <DetailItem label="Overlapping runs">
                                {cronJob.concurrencyPolicy ? (
                                    <>
                                        {cronJob.concurrencyPolicy}
                                        {CONCURRENCY_HINT[cronJob.concurrencyPolicy] ? <Hint>{CONCURRENCY_HINT[cronJob.concurrencyPolicy]}</Hint> : null}
                                    </>
                                ) : null}
                            </DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Runs">
                        <DetailList>
                            <DetailItem label="Active jobs">{formatNumber(cronJob.active)}</DetailItem>
                            <DetailItem label="Last run">
                                {cronJob.lastScheduleTime}
                                {cronJob.lastScheduledAt ? <Hint>{formatDateTime(cronJob.lastScheduledAt)}</Hint> : null}
                            </DetailItem>
                            <DetailItem label="Last success">
                                {formatDateTime(cronJob.lastSuccessfulAt) || <span className="text-muted-foreground">None recorded</span>}
                            </DetailItem>
                            <DetailItem label="Finished jobs kept">{historyText(cronJob)}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Age">{cronJob.age}</DetailItem>
                        </DetailList>
                    </DetailSection>
                </SheetSections>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="CronJob" name={name} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Cron job"
            icon={CalendarClock}
            name={name}
            namespace={namespace}
            status={<StatusDot tone={phaseTone(state)} label={state} />}
            yaml={{ resourceType: 'cronjobs' }}
            actions={<SuspendAction namespace={namespace} name={name} suspended={cronJob.suspend} disabled={isGone} />}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

const SECOND_NOUN = { one: 'second', other: 'seconds' }

/** What each concurrency policy does when a run is due while the previous one is still going. */
const CONCURRENCY_HINT: Record<string, string> = {
    Allow: 'A new run starts even while an earlier one is still going.',
    Forbid: 'A run is skipped while an earlier one is still going.',
    Replace: 'A new run stops the earlier one if it is still going.',
}

function Hint({ children }: { children: string }) {
    return <span className="block text-xs text-muted-foreground">{children}</span>
}

/** What each direction of the change does, in the words the confirmation and the toast use. */
const SUSPEND_COPY = {
    suspend: {
        question: 'Suspend',
        effect: 'No new jobs start until it is resumed. Jobs that are already running continue.',
        confirm: 'Suspend cron job',
        done: 'Cron job suspended',
        result: 'starts no new jobs until it is resumed.',
    },
    resume: {
        question: 'Resume',
        effect: 'New jobs start on schedule again. If a run was missed while it was suspended, one can start right away.',
        confirm: 'Resume cron job',
        done: 'Cron job resumed',
        result: 'runs on its schedule again.',
    },
}

interface SuspendActionProps {
    namespace: string
    name: string
    suspended: boolean
    disabled?: boolean
}

/** Suspend or resume, whichever applies. */
function SuspendAction({ namespace, name, suspended, disabled = false }: SuspendActionProps) {
    const [open, setOpen] = useState(false)
    // The change the dialog asks about, fixed when it opens. `suspended` flips as soon as the change
    // lands, while the dialog is still closing, and it must not turn into the opposite question.
    const [suspend, setSuspend] = useState(!suspended)
    const change = useSuspendCronJob()
    const copy = suspend ? SUSPEND_COPY.suspend : SUSPEND_COPY.resume

    const handleOpenChange = (next: boolean) => {
        if (!next) change.reset()
        setOpen(next)
    }

    const ask = () => {
        setSuspend(!suspended)
        setOpen(true)
    }

    const confirm = () => {
        change.mutate(
            { namespace, name, suspend },
            {
                onSuccess: () => {
                    toast.success(copy.done, { description: `${name} ${copy.result}` })
                    handleOpenChange(false)
                },
            },
        )
    }

    const Icon = suspended ? Play : Pause
    return (
        <>
            <Button variant="outline" size="sm" onClick={ask} disabled={disabled}>
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {suspended ? 'Resume' : 'Suspend'}
            </Button>
            <ConfirmDialog
                open={open}
                onOpenChange={handleOpenChange}
                title={`${copy.question} ${name}?`}
                description={copy.effect}
                confirmLabel={copy.confirm}
                onConfirm={confirm}
                isPending={change.isPending}
            >
                <ClusterTarget namespace={namespace} />
                {change.isError ? <InlineAlert>{change.error.message}</InlineAlert> : null}
            </ConfirmDialog>
        </>
    )
}
