import { describe, expect, it } from 'vitest'
import { deriveConnectionState, type DashboardStats } from './useCluster'

const stats = (status: string, totalNodes = 0): DashboardStats => ({
    clusterHealth: { status, totalNodes, readyNodes: totalNodes, notReady: 0 },
    namespaceCount: 0,
    accessStats: { activeUsers: 0, expiringSoon: 0, permanent: 0 },
    nodesWithMetrics: 0,
    unavailable: [],
    forbidden: [],
})

describe('deriveConnectionState', () => {
    it('reports request lifecycle states before interpreting health', () => {
        expect(deriveConnectionState(true, false)).toBe('checking')
        expect(deriveConnectionState(false, true)).toBe('disconnected')
    })

    it('keeps a reachable zero-node cluster connected', () => {
        expect(deriveConnectionState(false, false, stats('Healthy', 0))).toBe('connected')
    })

    it('preserves an explicit degraded health result', () => {
        expect(deriveConnectionState(false, false, stats('Degraded', 3))).toBe('degraded')
    })
})
