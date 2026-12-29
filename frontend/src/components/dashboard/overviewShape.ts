import type { DashboardStats } from '@/api'
import { summariseHealth, type AttentionItem } from './clusterHealth'
import { usageNote } from './usage'

/**
 * The parts of the overview that are there for some clusters and not for others. How many problems
 * a cluster has is unknown until it answers, but it is usually what it was last time: the loading
 * state reserves that much space, so the cards do not move when the answer arrives.
 */
export interface OverviewShape {
    /** The rows under the health headline. Their text rather than their number, because it may wrap. */
    attention: Pick<AttentionItem, 'text' | 'action'>[]
    /** The note under the capacity gauges, or `''` for none. */
    capacityNote: string
}

const STORAGE_KEY = 'bridge_overviewShape'

/** For a cluster not seen before. Never shown, only measured. */
const UNSEEN: OverviewShape = {
    attention: [{ text: '1 node is not ready', action: 'View nodes' }, { text: '1 access grant expires within 24 hours', action: 'Review access' }],
    capacityNote: 'This covers 4 of 5 nodes, not the whole cluster: the others report no usage, so their capacity is left out too.',
}

export function shapeOf(stats: DashboardStats): OverviewShape {
    return { attention: summariseHealth(stats).items.map(({ text, action }) => ({ text, action })), capacityNote: usageNote(stats) }
}

function readAll(): Record<string, OverviewShape> {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
        return stored && typeof stored === 'object' ? stored as Record<string, OverviewShape> : {}
    } catch {
        return {} // storage unavailable or damaged
    }
}

/** What the overview of this cluster looked like last time. */
export function recallShape(context: string): OverviewShape {
    const shape: Partial<OverviewShape> | undefined = readAll()[context]
    if (!shape || !Array.isArray(shape.attention) || typeof shape.capacityNote !== 'string') return UNSEEN
    return shape as OverviewShape
}

export function rememberShape(context: string, shape: OverviewShape): void {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [context]: shape }))
    } catch {
        // Cosmetic: without storage the first paint falls back to the usual shape.
    }
}
