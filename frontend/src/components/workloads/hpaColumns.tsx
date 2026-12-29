import type { HPAInfo } from '@/api'
import { ageColumn, Dash, nameColumn, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { formatCount, formatNumber } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

/*
 * How a horizontal pod autoscaler is listed, and how its numbers are judged. The API reports no
 * health for an autoscaler, so nothing here claims one: each status says only what its own
 * numbers show (replicas against the maximum, utilization against the target).
 */

export const HPA_NOUN = { one: 'autoscaler', other: 'autoscalers' }
export const hpaKey = (hpa: HPAInfo) => `${hpa.namespace}/${hpa.name}`
export const hpaSearchText = (hpa: HPAInfo) => `${hpa.name} ${hpa.namespace} ${hpa.targetKind} ${hpa.targetRef}`
export const hpaRowLabel = (hpa: HPAInfo) => `Open details for autoscaler ${hpa.name}`

export interface HPAStatus {
    tone: StatusTone
    /** Short form for a table cell: `20, at max`. */
    label: string
    /** Long form for the sheet header and tooltips: `20 replicas, the maximum`. */
    detail: string
}

const REPLICA_NOUN = { one: 'replica', other: 'replicas' }

/** Where the replica count stands: being changed, fixed, held at the maximum, or neither. */
export function hpaReplicaStatus(hpa: HPAInfo): HPAStatus {
    const { currentReplicas: current, desiredReplicas: desired, maxReplicas: max } = hpa
    const count = formatCount(current, REPLICA_NOUN)
    // Zero desired replicas is a goal only where the autoscaler may scale to zero. Otherwise it
    // means no count has been calculated, or scaling is off because the workload is at zero.
    const hasGoal = desired > 0 || hpa.minReplicas === 0
    if (hasGoal && desired !== current) {
        const goal = formatNumber(desired)
        return { tone: 'info', label: `${formatNumber(current)}, scaling to ${goal}`, detail: `${count}, scaling to ${goal}` }
    }
    // Equal limits pin the count on purpose. The autoscaler has not run out of room; it was given none.
    if (max > 0 && current === max && hpa.minReplicas === max) {
        return { tone: 'success', label: `${formatNumber(current)}, fixed`, detail: `${count}, fixed by an equal minimum and maximum` }
    }
    if (max > 0 && current >= max) {
        return { tone: 'warning', label: `${formatNumber(current)}, at max`, detail: `${count}, the maximum` }
    }
    return { tone: current > 0 ? 'success' : 'neutral', label: formatNumber(current), detail: count }
}

export interface HPAUtilization extends HPAStatus {
    current: number
    /** Null when the API reports a reading without a percentage target. */
    target: number | null
    /** `detail` cut down to fit the sheet header on a phone; the target is listed below it there. */
    summary: string
}

/**
 * Utilization against its target, read from the API's text (`45% / 80%`, `45%`).
 * Null when the autoscaler reports none (`-`).
 */
export function hpaUtilization(hpa: HPAInfo): HPAUtilization | null {
    const match = /^\s*(\d+)%(?:\s*\/\s*(\d+)%)?\s*$/.exec(hpa.utilization ?? '')
    if (!match) return null
    const current = Number(match[1])
    const reading = `${formatNumber(current)}%`
    if (match[2] === undefined) {
        const text = `${reading} utilization`
        return { current, target: null, tone: 'neutral', label: reading, detail: text, summary: text }
    }
    const target = Number(match[2])
    const goal = `${formatNumber(target)}%`
    const withinTarget = `${reading} utilization, target ${goal}`
    return current > target
        ? {
            current,
            target,
            tone: 'warning',
            label: `${reading} / ${goal}, above target`,
            detail: `${reading} utilization, above the ${goal} target`,
            summary: `${reading} utilization, above target`,
        }
        : { current, target, tone: 'success', label: `${reading} / ${goal}`, detail: withinTarget, summary: withinTarget }
}

/** The workload being scaled, as `Kind/name`. */
export function ScaleTarget({ hpa }: { hpa: HPAInfo }) {
    if (!hpa.targetRef) return <Dash />
    return (
        <>
            {hpa.targetKind ? <span className="text-muted-foreground">{hpa.targetKind}/</span> : null}
            <span className="font-mono text-[0.8125rem]">{hpa.targetRef}</span>
        </>
    )
}

const scaleTargetText = (hpa: HPAInfo) => (hpa.targetKind ? `${hpa.targetKind}/${hpa.targetRef}` : hpa.targetRef)

const RANGE_KEY = 'maxReplicas'

export const hpaColumns: Column<HPAInfo>[] = [
    nameColumn<HPAInfo>(),
    {
        key: 'target',
        header: 'Scales',
        width: '18%',
        sortable: true,
        sortingFn: (a, b) => scaleTargetText(a).localeCompare(scaleTargetText(b), undefined, { numeric: true }),
        hideBelow: 'lg',
        title: scaleTargetText,
        render: (hpa) => <ScaleTarget hpa={hpa} />,
    },
    {
        key: 'currentReplicas',
        header: 'Replicas',
        width: '10.5rem',
        sortable: true,
        title: (hpa) => `${hpaReplicaStatus(hpa).detail}. Allowed: ${formatNumber(hpa.minReplicas)} to ${formatNumber(hpa.maxReplicas)}.`,
        render: (hpa) => {
            const status = hpaReplicaStatus(hpa)
            return <StatusDot tone={status.tone} label={status.label} />
        },
    },
    {
        key: RANGE_KEY,
        header: 'Min / max',
        width: '7.5rem',
        sortable: true,
        sortingFn: (a, b) => a.maxReplicas - b.maxReplicas || a.minReplicas - b.minReplicas,
        hideBelow: 'xl',
        className: 'tabular-nums text-muted-foreground',
        render: (hpa) => `${formatNumber(hpa.minReplicas)} / ${formatNumber(hpa.maxReplicas)}`,
    },
    {
        key: 'utilization',
        header: 'Utilization',
        width: '14.5rem',
        sortable: true,
        hideBelow: 'md',
        // By the reading itself; autoscalers without one sort first.
        sortingFn: (a, b) => (hpaUtilization(a)?.current ?? -1) - (hpaUtilization(b)?.current ?? -1),
        title: (hpa) => hpaUtilization(hpa)?.detail,
        render: (hpa) => {
            const utilization = hpaUtilization(hpa)
            return utilization ? <StatusDot tone={utilization.tone} label={utilization.label} /> : <Dash />
        },
    },
    ageColumn<HPAInfo>(),
]

/** What makes room for Namespace; without it the name is cut to about ten characters. */
const HIDE_BELOW_WITH_NAMESPACE: Record<string, Column<HPAInfo>['hideBelow']> = { target: 'xl', utilization: 'lg' }

/** The range is left out here: it stays in the Replicas tooltip and in the sheet. */
export const hpaColumnsAllNamespaces = withNamespaceColumn(
    hpaColumns
        .filter((column) => column.key !== RANGE_KEY)
        .map((column): Column<HPAInfo> => ({ ...column, hideBelow: HIDE_BELOW_WITH_NAMESPACE[column.key] ?? column.hideBelow })),
)
