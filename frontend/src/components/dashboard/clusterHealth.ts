import type { DashboardStats } from '@/api'
import { formatCount, formatNumber } from '@/lib/format'
import { usageTone, type StatusTone } from '@/lib/status'
import { partialCoverage, readUsage } from './usage'

export interface AttentionItem {
    id: string
    tone: 'danger' | 'warning' | 'info'
    text: string
    /** Page where the problem can be looked at. */
    to: string
    action: string
}

export interface HealthSummary {
    tone: StatusTone
    /** One or two words for the badge. */
    label: string
    /** The node count as a sentence. */
    headline: string
    /** What the verdict rests on, or what the problem means. */
    detail: string
    /** What is wrong or due soon, most severe first. Empty when nothing is. */
    items: AttentionItem[]
}

const SEVERITY: Record<AttentionItem['tone'], number> = { danger: 0, warning: 1, info: 2 }

/** What the verdict covers. Never claims more than was measured: without metrics it is about nodes only. */
function usageDetail(hasCpu: boolean, hasMemory: boolean, partial: string): string {
    if (partial && (hasCpu || hasMemory)) {
        const what = hasCpu && hasMemory ? 'CPU and memory usage are' : `${hasCpu ? 'CPU' : 'Memory'} usage is`
        return `${what} in the normal range on ${partial}. The rest is not available.`
    }
    if (hasCpu && hasMemory) return 'CPU and memory usage are in the normal range.'
    if (!hasCpu && !hasMemory) return 'CPU and memory usage are not available, so this covers the nodes only.'
    return `${hasCpu ? 'CPU' : 'Memory'} usage is in the normal range. ${hasCpu ? 'Memory' : 'CPU'} usage is not available.`
}

function nodeHeadline(total: number, ready: number, notReady: number, canList: boolean): string {
    if (!canList) return 'Node health is not available'
    if (total === 0) return 'No nodes reported'
    if (notReady === 0) return total === 1 ? 'The node is ready' : `All ${formatNumber(total)} nodes are ready`
    if (ready === 0) return total === 1 ? 'The node is not ready' : `None of the ${formatNumber(total)} nodes are ready`
    return `${formatNumber(ready)} of ${formatNumber(total)} nodes are ready`
}

/** Turns the numbers of the dashboard API into what a person asks first: is it healthy, and if not, what is wrong. */
export function summariseHealth(stats: DashboardStats): HealthSummary {
    const { totalNodes, readyNodes, notReady } = stats.clusterHealth
    const cpu = readUsage('cpu', stats.cpu)
    const memory = readUsage('memory', stats.memory)
    const partial = partialCoverage(stats)
    const canListNodes = !stats.unavailable.includes('nodes')
    const items: AttentionItem[] = []

    if (notReady > 0) {
        items.push({
            id: 'nodes',
            tone: readyNodes === 0 ? 'danger' : 'warning',
            text: `${formatCount(notReady, { one: 'node is', other: 'nodes are' })} not ready`,
            to: '/nodes',
            action: 'View nodes',
        })
    }

    for (const [id, name, reading] of [['cpu', 'CPU', cpu], ['memory', 'Memory', memory]] as const) {
        if (!reading) continue
        const tone = usageTone(reading.percent)
        if (tone !== 'warning' && tone !== 'danger') continue
        items.push({ id, tone, text: `${name} usage is at ${reading.percentText} of capacity${partial ? ` on ${partial}` : ''}`, to: '/nodes', action: 'View nodes' })
    }

    if (stats.accessStats.expiringSoon > 0) {
        items.push({
            id: 'access',
            // Grants are meant to expire; this is a reminder, not a fault.
            tone: 'info',
            text: `${formatCount(stats.accessStats.expiringSoon, { one: 'access grant expires', other: 'access grants expire' })} within 24 hours`,
            to: '/team-access',
            action: 'Review access',
        })
    }

    items.sort((a, b) => SEVERITY[a.tone] - SEVERITY[b.tone])

    const headline = nodeHeadline(totalNodes, readyNodes, notReady, canListNodes)
    const worst = items.find((item) => item.tone !== 'info')
    if (worst) {
        return {
            // The worst problem sets the tone: memory at 95% stays critical when only one node is down.
            tone: worst.tone,
            label: notReady > 0 ? 'Degraded' : 'Needs attention',
            headline,
            detail: totalNodes > 0 && readyNodes === 0 ? 'New pods cannot be scheduled until a node is ready.' : 'This needs attention:',
            items,
        }
    }
    if (totalNodes === 0) {
        return {
            tone: 'neutral',
            label: 'Unknown',
            headline,
            detail: canListNodes ? 'Pods cannot run until a node joins the cluster.' : 'Your access does not include listing nodes.',
            items,
        }
    }
    return { tone: 'success', label: 'Healthy', headline, detail: usageDetail(cpu !== null, memory !== null, partial), items }
}
