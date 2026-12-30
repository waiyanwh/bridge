import { describe, expect, it } from 'vitest'
import type { EventInfo } from '@/api'
import { newestWarnings } from './warnings'

const event = (over: Partial<EventInfo>): EventInfo => ({
    type: 'Warning', reason: 'BackOff', objectKind: 'Pod', objectName: 'api', objectNs: 'default', message: 'Back-off',
    count: 1, firstSeen: '5m', lastSeen: '2026-12-01 09:00:00', lastSeenAge: '5m', sourceComponent: 'kubelet', ...over,
})

describe('newestWarnings', () => {
    it('sorts newest first, puts events without a time last and applies the limit', () => {
        const rows = newestWarnings([
            event({ objectName: 'never', lastSeen: '0001-01-01 00:00:00' }),
            event({ objectName: 'old', lastSeen: '2026-12-01 08:00:00' }),
            event({ objectName: 'new', lastSeen: '2026-12-01 10:00:00' }),
        ], 5)
        expect(rows.map((row) => row.event.objectName)).toEqual(['new', 'old', 'never'])
        expect(rows[2].seenAt).toBe('')
        expect(newestWarnings([event({}), event({})], 1)).toHaveLength(1)
    })

    it('gives rows keys that are unique and survive a change of age', () => {
        const [first, second] = newestWarnings([event({}), event({})], 5)
        expect(first.key).not.toBe(second.key)
        expect(newestWarnings([event({ firstSeen: '6m', lastSeenAge: '6m' })], 5)[0].key).toBe(first.key)
    })
})
