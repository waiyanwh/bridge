import { describe, expect, it } from 'vitest'
import type { DashboardStats } from '@/api'
import { summariseHealth } from './clusterHealth'

function stats(ready: number, total: number, rest: Partial<DashboardStats> = {}): DashboardStats {
    return {
        clusterHealth: { status: ready < total ? 'Degraded' : 'Healthy', totalNodes: total, readyNodes: ready, notReady: total - ready },
        namespaceCount: 4,
        accessStats: { activeUsers: 0, expiringSoon: 0, permanent: 0 },
        cpu: { usage: '2000m', capacity: '8000m', percentage: 25 },
        memory: { usage: '8.0Gi', capacity: '32.0Gi', percentage: 25 },
        nodesWithMetrics: total,
        unavailable: [],
        forbidden: [],
        ...rest,
    }
}

const memoryAt = (percentage: number) => ({ usage: '30.0Gi', capacity: '32.0Gi', percentage })

describe('summariseHealth', () => {
    it('is healthy when nodes are ready and usage is normal', () => {
        expect(summariseHealth(stats(3, 3))).toMatchObject({ tone: 'success', label: 'Healthy', headline: 'All 3 nodes are ready', items: [] })
        expect(summariseHealth(stats(1, 1)).headline).toBe('The node is ready')
    })

    it('says what it could not check when metrics are missing', () => {
        expect(summariseHealth(stats(3, 3, { cpu: undefined, memory: undefined })).detail).toMatch(/covers the nodes only/)
        expect(summariseHealth(stats(3, 3, { cpu: undefined })).detail).toBe('Memory usage is in the normal range. CPU usage is not available.')
    })

    it('is unknown, not healthy, when no nodes are reported', () => {
        expect(summariseHealth(stats(0, 0, { cpu: undefined, memory: undefined }))).toMatchObject({ tone: 'neutral', label: 'Unknown', headline: 'No nodes reported' })
    })

    it('says that nodes could not be listed instead of reporting none', () => {
        expect(summariseHealth(stats(0, 0, { cpu: undefined, memory: undefined, unavailable: ['nodes'], forbidden: ['nodes'] }))).toMatchObject({
            tone: 'neutral', label: 'Unknown', headline: 'Node health is not available', detail: 'Your access does not include listing nodes.',
        })
    })

    it('does not pass partial metrics off as the whole cluster', () => {
        expect(summariseHealth(stats(3, 3, { nodesWithMetrics: 2 })).detail).toBe('CPU and memory usage are in the normal range on 2 of 3 nodes. The rest is not available.')
        expect(summariseHealth(stats(3, 3, { nodesWithMetrics: 2, memory: memoryAt(95) })).items[0].text).toBe('Memory usage is at 95% of capacity on 2 of 3 nodes')
    })

    it('grades missing nodes', () => {
        expect(summariseHealth(stats(2, 3))).toMatchObject({ tone: 'warning', label: 'Degraded', headline: '2 of 3 nodes are ready' })
        expect(summariseHealth(stats(0, 3))).toMatchObject({ tone: 'danger', headline: 'None of the 3 nodes are ready' })
    })

    it('takes the tone of the worst problem and lists it first', () => {
        const summary = summariseHealth(stats(2, 3, { memory: memoryAt(95) }))
        expect(summary).toMatchObject({ tone: 'danger', label: 'Degraded' })
        expect(summary.items.map((item) => item.id)).toEqual(['memory', 'nodes'])
    })

    it('flags high usage from 80%', () => {
        expect(summariseHealth(stats(3, 3, { memory: memoryAt(79) })).label).toBe('Healthy')
        expect(summariseHealth(stats(3, 3, { memory: memoryAt(80) }))).toMatchObject({ tone: 'warning', label: 'Needs attention' })
    })

    it('mentions expiring grants without calling the cluster unhealthy', () => {
        const summary = summariseHealth(stats(3, 3, { accessStats: { activeUsers: 2, expiringSoon: 1, permanent: 0 } }))
        expect(summary.label).toBe('Healthy')
        expect(summary.items).toMatchObject([{ tone: 'info', text: '1 access grant expires within 24 hours' }])
    })
})
