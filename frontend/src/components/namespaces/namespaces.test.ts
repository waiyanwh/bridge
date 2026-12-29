import { describe, expect, it } from 'vitest'
import type { QuotaResource } from '@/api'
import type { Pod } from '@/types'
import { toNamespaceRows } from './namespaceColumns'
import { describeUsage, formatQuotaValue, quotaLabel, usageGroups } from './quotaUsage'

const pod = (namespace: string, status: string) => ({ namespace, status }) as Pod

describe('toNamespaceRows', () => {
    it('counts pods and failures per namespace', () => {
        const rows = toNamespaceRows(['a', 'b'], [pod('a', 'Running'), pod('a', 'CrashLoopBackOff'), pod('gone', 'Running')], false)
        expect(rows.map(({ name, pods, failing }) => [name, pods, failing])).toEqual([['a', 2, 1], ['b', 0, 0]])
    })

    it('says whether missing counts are on their way', () => {
        expect(toNamespaceRows(['a'], undefined, false)[0]).toMatchObject({ pods: null, counts: 'loading' })
        expect(toNamespaceRows(['a'], undefined, true)[0]).toMatchObject({ pods: null, counts: 'unavailable' })
    })
})

const limit = (overrides: Partial<QuotaResource>): QuotaResource => ({
    name: 'pods', group: 'objects', unit: 'count', hard: '10', used: '0', hardValue: 10, usedValue: 0, percent: 0, ...overrides,
})
const describeLimit = (overrides: Partial<QuotaResource>) => describeUsage(usageGroups([limit(overrides)])[0].usages[0])

describe('quota usage', () => {
    it('groups every limit and leaves out empty groups', () => {
        const groups = usageGroups([
            limit({ name: 'count/jobs.batch' }),
            limit({ name: 'limits.memory', group: 'compute', unit: 'bytes', hardValue: 2 ** 34, usedValue: 0 }),
            limit({ name: 'requests.cpu', group: 'compute', unit: 'cpu', hardValue: 20000, usedValue: 250 }),
        ])
        expect(groups.map(({ title, usages }) => [title, usages.map(({ label, used, hard }) => `${label}: ${used} of ${hard}`)])).toEqual([
            ['Compute', ['CPU requests: 250m of 20 cores', 'Memory limits: 0 of 16.0 GiB']],
            ['Objects', ['jobs.batch: 0 of 10']],
        ])
        expect(usageGroups([])).toEqual([])
    })

    it('names storage classes and keeps unknown keys', () => {
        expect(quotaLabel('gp3.storageclass.storage.k8s.io/requests.storage')).toBe('gp3: storage')
        expect(quotaLabel('gp3.storageclass.storage.k8s.io/persistentvolumeclaims')).toBe('gp3: volume claims')
        expect(quotaLabel('requests.nvidia.com/gpu')).toBe('requests.nvidia.com/gpu')
    })

    it('formats each unit', () => {
        expect(formatQuotaValue(4250, 'cpu')).toBe('4.25 cores')
        expect(formatQuotaValue(1000, 'cpu')).toBe('1 core')
        expect(formatQuotaValue(3 * 2 ** 40, 'bytes')).toBe('3.0 TiB')
        expect(formatQuotaValue(0, 'bytes')).toBe('0')
    })

    it('rounds down until the limit is reached', () => {
        expect(describeLimit({ percent: 99.6 })).toEqual({ tone: 'danger', text: '99% used, almost full' })
        expect(describeLimit({ percent: 100 })).toEqual({ tone: 'danger', text: '100% used, nothing left' })
        expect(describeLimit({ percent: 30 })).toEqual({ tone: 'success', text: '30% used' })
    })

    it('reads a limit of 0 as nothing allowed, not as nothing used', () => {
        expect(describeLimit({ hard: '0', hardValue: 0 })).toEqual({ tone: 'neutral', text: 'None allowed' })
        expect(describeLimit({ hard: '0', hardValue: 0, used: '2', usedValue: 2 })).toEqual({ tone: 'danger', text: 'None allowed' })
    })

    it('does not call usage that was not counted 0%', () => {
        expect(describeLimit({ used: '' })).toEqual({ tone: 'neutral', text: 'Not counted yet' })
    })
})
