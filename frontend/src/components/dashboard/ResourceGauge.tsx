import type { ReactNode } from 'react'
import type { ResourceUsage } from '@/api'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusDot } from '@/components/ui/status-dot'
import { usageTone, type StatusTone } from '@/lib/status'
import { cn } from '@/lib/utils'
import { readUsage, type ResourceKind } from './usage'

const LABEL: Record<ResourceKind, string> = { cpu: 'CPU', memory: 'Memory' }

// Fill and track are two steps of the same colour, so the state reads across the whole bar.
const BAR: Record<StatusTone, { fill: string; track: string }> = {
    success: { fill: 'bg-status-success', track: 'bg-status-success/20' },
    warning: { fill: 'bg-status-warning', track: 'bg-status-warning/20' },
    danger: { fill: 'bg-status-danger', track: 'bg-status-danger/20' },
    info: { fill: 'bg-status-info', track: 'bg-status-info/20' },
    neutral: { fill: 'bg-status-neutral', track: 'bg-muted' },
}

const LEVEL: Record<StatusTone, string> = {
    success: 'Normal',
    warning: 'High',
    danger: 'Critical',
    info: 'Normal',
    neutral: 'Normal',
}

/** The outline every state of a gauge shares, so loading, a figure and a missing figure take the same space. */
function GaugeFrame({ kind, status, value, bar, used, free }: {
    kind: ResourceKind
    status: ReactNode
    value: ReactNode
    bar: ReactNode
    used: ReactNode
    free?: ReactNode
}) {
    return (
        <div className="min-w-0">
            <div className="flex h-5 items-center justify-between gap-3">
                <h3 className="text-sm font-medium">{LABEL[kind]}</h3>
                {status}
            </div>
            <div className="mt-1.5 flex h-8 items-center text-2xl font-semibold leading-8 tabular-nums">{value}</div>
            <div className="mt-1.5">{bar}</div>
            <div className="mt-2 min-h-5 text-sm leading-5 tabular-nums [overflow-wrap:anywhere]">{used}</div>
            <div className="min-h-4 text-xs leading-4 tabular-nums text-muted-foreground [overflow-wrap:anywhere]">{free}</div>
        </div>
    )
}

/**
 * One resource against its capacity: the percentage, a bar, and the quantities behind it.
 * A bar rather than a dial, so CPU and memory line up and can be compared at a glance.
 */
export function ResourceGauge({ kind, usage }: { kind: ResourceKind; usage: ResourceUsage | undefined }) {
    const reading = readUsage(kind, usage)
    if (!reading) {
        return (
            <GaugeFrame
                kind={kind}
                status={<StatusDot tone="neutral" label="No data" className="shrink-0" />}
                value={<span className="text-base font-medium text-muted-foreground">Not available</span>}
                bar={<div className="h-2 rounded-full bg-muted" />}
                used={null}
            />
        )
    }

    const tone = usageTone(reading.percent)
    const width = Math.min(reading.percent, 100)
    return (
        <GaugeFrame
            kind={kind}
            status={<StatusDot tone={tone} label={LEVEL[tone]} className="shrink-0" />}
            value={reading.percentText}
            bar={
                <div
                    role="meter"
                    aria-label={`${LABEL[kind]} usage`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={width}
                    aria-valuetext={`${reading.percentText}, ${reading.used}`}
                    className={cn('h-2 overflow-hidden rounded-full', BAR[tone].track)}
                >
                    {/* No transition: the value changes on every poll, and a bar that keeps sliding is noise. */}
                    <div className={cn('h-full rounded-full', BAR[tone].fill)} style={{ width: `${width}%` }} />
                </div>
            }
            used={reading.used}
            free={reading.free}
        />
    )
}

export function ResourceGaugeSkeleton({ kind }: { kind: ResourceKind }) {
    return (
        <GaugeFrame
            kind={kind}
            status={<Skeleton className="h-4 w-16" />}
            value={<Skeleton className="h-6 w-14" />}
            bar={<Skeleton className="h-2 rounded-full" />}
            used={<div className="flex h-5 items-center"><Skeleton className="h-4 w-40 max-w-full" /></div>}
        />
    )
}
