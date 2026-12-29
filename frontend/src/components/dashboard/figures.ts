import type { DashboardStats } from '@/api'
import { formatCount, formatNumber } from '@/lib/format'

/*
 * The figure the overview shows next to a page's name. The API answers 0 for a kind it could not
 * list and names it in `unavailable`: that is "not available", never "none".
 */

export interface Figure {
    value?: string
    detail?: string
}

const NOT_AVAILABLE: Figure = { detail: 'Not available' }

export function nodesFigure({ clusterHealth: { totalNodes, readyNodes }, unavailable }: DashboardStats): Figure {
    if (unavailable.includes('nodes')) return NOT_AVAILABLE
    if (totalNodes === 0) return { detail: 'None' }
    return { value: `${formatNumber(readyNodes)} of ${formatNumber(totalNodes)}`, detail: 'ready' }
}

export function namespacesFigure({ namespaceCount, unavailable }: DashboardStats): Figure {
    return unavailable.includes('namespaces') ? NOT_AVAILABLE : { value: formatNumber(namespaceCount) }
}

export function accessFigure({ accessStats: { activeUsers, permanent, expiringSoon }, unavailable }: DashboardStats): Figure {
    if (unavailable.includes('accessGrants')) return NOT_AVAILABLE
    if (activeUsers === 0) return { detail: 'No active grants' }
    const parts: string[] = []
    if (permanent > 0) parts.push(`${formatNumber(permanent)} permanent`)
    if (expiringSoon > 0) parts.push(`${formatNumber(expiringSoon)} expiring in 24 h`)
    return { value: formatCount(activeUsers, { one: 'grant', other: 'grants' }), detail: parts.join(' · ') }
}
