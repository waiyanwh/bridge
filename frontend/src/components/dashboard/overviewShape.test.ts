import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardStats } from '@/api'
import { recallShape, rememberShape, shapeOf } from './overviewShape'

const STATS: DashboardStats = {
    clusterHealth: { status: 'Degraded', totalNodes: 5, readyNodes: 4, notReady: 1 },
    namespaceCount: 3,
    accessStats: { activeUsers: 1, expiringSoon: 1, permanent: 0 },
    cpu: { usage: '1000m', capacity: '4000m', percentage: 25 },
    memory: { usage: '1Gi', capacity: '4Gi', percentage: 25 },
    nodesWithMetrics: 4,
    unavailable: [],
    forbidden: [],
}

let stored: Record<string, string>
beforeEach(() => {
    stored = {}
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => stored[key] ?? null,
        setItem: (key: string, value: string) => { stored[key] = value },
    })
})

describe('overview shape', () => {
    it('is what the overview shows for these figures', () => {
        const shape = shapeOf(STATS)
        expect(shape.attention.map((row) => row.text)).toEqual(['1 node is not ready', '1 access grant expires within 24 hours'])
        expect(shape.capacityNote).toContain('4 of 5 nodes')
    })

    it('is remembered per cluster', () => {
        const healthy = shapeOf({ ...STATS, clusterHealth: { status: 'Healthy', totalNodes: 5, readyNodes: 5, notReady: 0 }, accessStats: { activeUsers: 0, expiringSoon: 0, permanent: 0 }, nodesWithMetrics: 5 })
        rememberShape('prod', healthy)
        rememberShape('staging', shapeOf(STATS))
        expect(recallShape('prod')).toEqual({ attention: [], capacityNote: '' })
        expect(recallShape('staging')).toEqual(shapeOf(STATS))
        expect(recallShape('unseen').attention).toHaveLength(2)
    })

    it('survives damaged or missing storage', () => {
        stored.bridge_overviewShape = '{"prod":{"attention":3}}'
        expect(recallShape('prod').attention).toHaveLength(2)
        stored.bridge_overviewShape = 'not json'
        expect(recallShape('prod').attention).toHaveLength(2)
        vi.stubGlobal('localStorage', undefined)
        expect(() => rememberShape('prod', shapeOf(STATS))).not.toThrow()
        expect(recallShape('prod').attention).toHaveLength(2)
    })
})
