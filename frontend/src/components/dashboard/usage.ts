import type { DashboardStats, ResourceUsage } from '@/api'
import { formatNumber } from '@/lib/format'

export type ResourceKind = 'cpu' | 'memory'

export interface UsageReading {
    /** Share of capacity in use, a whole number. Above 100 when nodes report more than their capacity. */
    percent: number
    /** The share as text: "71%", or "<1%" for usage that rounds down to nothing. */
    percentText: string
    /** "150.2 of 212 cores in use". */
    used: string
    /** "61.8 cores free", or `''` when that cannot be worked out. */
    free: string
}

const tenths = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
const hundredths = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })

/** Cores or GiB as a number, or `null` when the quantity is not in the form the dashboard API sends (`4500m`, `12.5Gi`). */
function parseQuantity(kind: ResourceKind, raw: string | undefined): number | null {
    const match = (kind === 'cpu' ? /^(\d+)m$/ : /^(\d+(?:\.\d+)?)Gi$/).exec(raw ?? '')
    if (!match) return null
    return kind === 'cpu' ? Number(match[1]) / 1000 : Number(match[1])
}

function formatQuantity(value: number): string {
    return (value < 10 ? hundredths : tenths).format(value)
}

function unit(kind: ResourceKind, amount: number): string {
    if (kind === 'memory') return 'GiB'
    return amount === 1 ? 'core' : 'cores'
}

/**
 * One resource of the dashboard answer, ready to show, or `null` when there is no real figure.
 *
 * The API leaves a resource out when it has no metrics or no capacity. It answers "0m" and 0% when
 * the metrics API works but no node has reported yet; a running node never uses nothing, so that is
 * a missing figure too, not an idle cluster.
 */
export function readUsage(kind: ResourceKind, usage: ResourceUsage | undefined): UsageReading | null {
    if (!usage || !Number.isFinite(usage.percentage) || usage.percentage < 0) return null
    const used = parseQuantity(kind, usage.usage)
    const total = parseQuantity(kind, usage.capacity)
    if (used === 0 || total === 0) return null

    const percent = Math.round(usage.percentage)
    const percentText = percent === 0 ? '<1%' : `${percent}%`
    if (used === null || total === null) {
        return { percent, percentText, used: `${usage.usage} of ${usage.capacity} in use`, free: '' }
    }
    const free = total - used
    return {
        percent,
        percentText,
        used: `${formatQuantity(used)} of ${formatQuantity(total)} ${unit(kind, total)} in use`,
        free: free >= 0 ? `${formatQuantity(free)} ${unit(kind, free)} free` : '',
    }
}

/** "4 of 5 nodes" when only some nodes report usage, or `''` when the figures cover the whole cluster. */
export function partialCoverage({ nodesWithMetrics, clusterHealth: { totalNodes } }: DashboardStats): string {
    return nodesWithMetrics > 0 && nodesWithMetrics < totalNodes ? `${formatNumber(nodesWithMetrics)} of ${formatNumber(totalNodes)} nodes` : ''
}

/** Why a figure is missing or does not cover the whole cluster, or `''` when there is nothing to explain. */
export function usageNote(stats: DashboardStats): string {
    const missing = [readUsage('cpu', stats.cpu), readUsage('memory', stats.memory)].filter((reading) => reading === null).length
    if (missing > 0 && stats.unavailable.includes('nodes')) return 'Usage is measured against the capacity of the nodes, and your access does not include listing them.'
    if (missing > 0 && stats.clusterHealth.totalNodes === 0) return 'Usage is measured against the capacity of the nodes, and no nodes were reported.'
    if (missing > 0) {
        return `${missing === 2 ? 'Usage figures are' : 'One usage figure is'} missing. Bridge reads them from metrics-server, which is not installed, has not collected data yet, or is not open to your access.`
    }
    const partial = partialCoverage(stats)
    return partial ? `This covers ${partial}, not the whole cluster: the others report no usage, so their capacity is left out too.` : ''
}
