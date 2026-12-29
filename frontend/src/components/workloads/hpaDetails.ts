import type { HPACondition, HPAMetric, HPAMetricValue, HPAScalingRules } from '@/api'
import { formatCount, formatNumber } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

/* How an autoscaler's metrics, conditions and scaling limits are put into words. */

/** Where a metric comes from. */
export function metricSource({ type, container, object }: HPAMetric): string {
    switch (type) {
        case 'Resource': return 'Resource usage of the pods'
        case 'ContainerResource': return `Resource usage of the container ${container ?? ''}`.trim()
        case 'Pods': return 'Metric of the pods'
        case 'Object': return object ? `Metric of ${object}` : 'Metric of another object'
        case 'External': return 'Metric from outside the cluster'
        default: return type
    }
}

/**
 * A quantity as people read it. Averages arrive in thousandths (`41500m` is 41.5), and memory readings in
 * bytes or even thousandths of one. Anything already short stays as the API wrote it.
 */
export function quantityText(quantity: string, isMemory: boolean): string {
    const match = /^(\d+)(m?)$/.exec(quantity)
    if (!match) return quantity
    const amount = Number(match[1]) / (match[2] ? 1000 : 1)
    if (isMemory && amount >= MEBIBYTE) return `${formatNumber(Math.round(amount / MEBIBYTE))}Mi`
    return match[2] && amount < 1 ? quantity : formatNumber(amount)
}

const MEBIBYTE = 1024 ** 2

/** The one value of a reading or a target that the target's type makes count. */
function valueText(value: HPAMetricValue | undefined, { name, type, target }: HPAMetric): string | null {
    if (!value) return null
    if (target.type === 'Utilization') return value.averageUtilization === undefined ? null : `${formatNumber(value.averageUtilization)}%`
    const isMemory = name === 'memory' && (type === 'Resource' || type === 'ContainerResource')
    if (target.type === 'AverageValue') return value.averageValue ? `${quantityText(value.averageValue, isMemory)} per pod` : null
    return value.value ? quantityText(value.value, isMemory) : null
}

/**
 * A metric's reading against its target. Only percentages are graded: quantities come in mixed
 * units (`500m`, `2Gi`), and the autoscaler's own conditions say how it judges them.
 */
export function metricReading(metric: HPAMetric): { tone: StatusTone; label: string } {
    const { target, current } = metric
    const goal = valueText(target, metric)
    const reading = valueText(current, metric)
    if (reading === null) return { tone: 'neutral', label: goal === null ? 'No reading' : `No reading, target ${goal}` }
    if (goal === null) return { tone: 'neutral', label: reading }

    const usage = current?.averageUtilization
    const limit = target.averageUtilization
    if (target.type !== 'Utilization' || usage === undefined || limit === undefined) {
        return { tone: 'neutral', label: `${reading}, target ${goal}` }
    }
    return usage > limit
        ? { tone: 'warning', label: `${reading}, above the ${goal} target` }
        : { tone: 'success', label: `${reading}, target ${goal}` }
}

const CONDITION_LABELS: Record<string, Record<string, string>> = {
    AbleToScale: { True: 'Able to scale', False: 'Unable to scale' },
    ScalingActive: { True: 'Scaling active', False: 'Scaling not active' },
    ScalingLimited: { True: 'Held at a replica limit', False: 'Within the replica limits' },
}

export function conditionLabel({ type, status }: HPACondition): string {
    return CONDITION_LABELS[type]?.[status] ?? `${type}: ${status}`
}

/**
 * Tone of a condition. Being held at a limit is normal at the minimum and with equal limits, and
 * scaling is off by choice when the workload was set to zero replicas; neither is a fault.
 */
export function conditionTone({ type, status, reason }: HPACondition): StatusTone {
    if (type !== 'AbleToScale' && type !== 'ScalingActive') return 'neutral'
    if (status === 'True') return 'success'
    if (status === 'False' && reason !== 'ScalingDisabled') return 'warning'
    return 'neutral'
}

const POD_NOUN = { one: 'pod', other: 'pods' }
const SECOND_NOUN = { one: 'second', other: 'seconds' }

/** The limits for one direction, one sentence each. */
export function scalingRuleLines(rules: HPAScalingRules | undefined, direction: 'up' | 'down'): string[] {
    if (!rules) return ['Kubernetes defaults']
    if (rules.selectPolicy === 'Disabled') return [`Disabled. The autoscaler never scales ${direction}.`]

    const policies = (rules.policies ?? []).map(({ type, value, periodSeconds }) => {
        const amount = type === 'Percent' ? `${formatNumber(value)}% of the pods` : formatCount(value, POD_NOUN)
        return `Up to ${amount} every ${formatCount(periodSeconds, SECOND_NOUN)}`
    })
    const lines = [...policies]
    if (policies.length > 1) {
        lines.push(rules.selectPolicy === 'Min' ? 'The limit that allows the smallest change applies.' : 'The limit that allows the largest change applies.')
    }
    const window = rules.stabilizationWindowSeconds
    if (window === 0) lines.push('Acts at once, without a stabilization window')
    if (window) lines.push(`Stabilization window of ${formatCount(window, SECOND_NOUN)}`)
    return lines.length > 0 ? lines : ['Kubernetes defaults']
}
