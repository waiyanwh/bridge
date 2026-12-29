import { describe, expect, it } from 'vitest'
import type { DashboardStats } from '@/api'
import { readUsage, usageNote } from './usage'

describe('readUsage', () => {
    it('describes CPU in cores and memory in GiB', () => {
        expect(readUsage('cpu', { usage: '150240m', capacity: '212000m', percentage: 70 })).toEqual({
            percent: 70, percentText: '70%', used: '150.2 of 212 cores in use', free: '61.8 cores free',
        })
        expect(readUsage('memory', { usage: '3.5Gi', capacity: '7.7Gi', percentage: 45 })).toEqual({
            percent: 45, percentText: '45%', used: '3.5 of 7.7 GiB in use', free: '4.2 GiB free',
        })
        expect(readUsage('cpu', { usage: '250m', capacity: '1000m', percentage: 25 })?.used).toBe('0.25 of 1 core in use')
    })

    it('has no reading when there is nothing to measure', () => {
        expect(readUsage('cpu', undefined)).toBeNull()
        expect(readUsage('cpu', { usage: '100m', capacity: '0m', percentage: 0 })).toBeNull()
        expect(readUsage('cpu', { usage: '100m', capacity: '0m', percentage: Number.NaN })).toBeNull()
        expect(readUsage('cpu', { usage: '100m', capacity: '0m', percentage: Number.POSITIVE_INFINITY })).toBeNull()
    })

    it('takes zero usage as "no node has reported", not as idle', () => {
        expect(readUsage('cpu', { usage: '0m', capacity: '8000m', percentage: 0 })).toBeNull()
        expect(readUsage('memory', { usage: '0.0Gi', capacity: '32.0Gi', percentage: 0 })).toBeNull()
    })

    it('says "<1%" for small usage and leaves out negative free space', () => {
        expect(readUsage('cpu', { usage: '40m', capacity: '8000m', percentage: 0 })?.percentText).toBe('<1%')
        expect(readUsage('cpu', { usage: '9000m', capacity: '8000m', percentage: 112 })).toMatchObject({ percentText: '112%', free: '' })
    })

    it('falls back to the raw text for quantities in another form', () => {
        expect(readUsage('memory', { usage: '900Mi', capacity: '2000Mi', percentage: 45 })).toMatchObject({ used: '900Mi of 2000Mi in use', free: '' })
    })
})

describe('usageNote', () => {
    const stats = (overrides: Partial<DashboardStats> = {}): DashboardStats => ({
        clusterHealth: { status: 'Healthy', totalNodes: 5, readyNodes: 5, notReady: 0 },
        namespaceCount: 4,
        accessStats: { activeUsers: 0, expiringSoon: 0, permanent: 0 },
        cpu: { usage: '2000m', capacity: '8000m', percentage: 25 },
        memory: { usage: '8.0Gi', capacity: '32.0Gi', percentage: 25 },
        nodesWithMetrics: 5,
        unavailable: [],
        forbidden: [],
        ...overrides,
    })

    it('explains partial and missing figures, and nothing else', () => {
        expect(usageNote(stats())).toBe('')
        expect(usageNote(stats({ nodesWithMetrics: 4 }))).toMatch(/^This covers 4 of 5 nodes, not the whole cluster/)
        expect(usageNote(stats({ nodesWithMetrics: 0, cpu: undefined, memory: undefined }))).toMatch(/metrics-server/)
        expect(usageNote(stats({
            clusterHealth: { status: 'Unknown', totalNodes: 0, readyNodes: 0, notReady: 0 },
            nodesWithMetrics: 0, cpu: undefined, memory: undefined, unavailable: ['nodes'],
        }))).toMatch(/your access does not include listing them/)
    })
})
