import { describe, expect, it } from 'vitest'
import type { DashboardStats } from '@/api'
import { accessFigure, namespacesFigure, nodesFigure } from './figures'

const stats = (overrides: Partial<DashboardStats> = {}): DashboardStats => ({
    clusterHealth: { status: 'Healthy', totalNodes: 0, readyNodes: 0, notReady: 0 },
    namespaceCount: 0,
    accessStats: { activeUsers: 0, expiringSoon: 0, permanent: 0 },
    nodesWithMetrics: 0,
    unavailable: [],
    forbidden: [],
    ...overrides,
})

describe('overview figures', () => {
    it('tells "none" from "could not look"', () => {
        const blind = stats({ unavailable: ['nodes', 'namespaces', 'accessGrants'] })
        for (const figure of [nodesFigure, namespacesFigure, accessFigure]) expect(figure(blind)).toEqual({ detail: 'Not available' })

        expect(nodesFigure(stats())).toEqual({ detail: 'None' })
        expect(accessFigure(stats())).toEqual({ detail: 'No active grants' })
    })

    it('shows the counts', () => {
        const busy = stats({
            clusterHealth: { status: 'Degraded', totalNodes: 5, readyNodes: 4, notReady: 1 },
            namespaceCount: 1200,
            accessStats: { activeUsers: 3, expiringSoon: 1, permanent: 2 },
        })
        expect(nodesFigure(busy)).toEqual({ value: '4 of 5', detail: 'ready' })
        expect(namespacesFigure(busy)).toEqual({ value: '1,200' })
        expect(accessFigure(busy)).toEqual({ value: '3 grants', detail: '2 permanent · 1 expiring in 24 h' })
    })
})
