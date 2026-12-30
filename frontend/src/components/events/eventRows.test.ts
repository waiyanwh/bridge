import { describe, expect, it } from 'vitest'
import type { EventInfo } from '@/api'
import { eventOccurrences, eventSeenAt, isWarningEvent, toEventRows } from './eventRows'

function event(overrides: Partial<EventInfo> = {}): EventInfo {
    return {
        type: 'Normal', reason: 'Pulled', objectKind: 'Pod', objectName: 'api-1', objectNs: 'default', message: 'Image pulled',
        count: 1, firstSeen: '5m', lastSeen: '2026-01-01 10:00:00', lastSeenAge: '5m', sourceComponent: 'kubelet', ...overrides,
    }
}

describe('toEventRows', () => {
    it('keeps the key of an event as it repeats and ages', () => {
        const [before] = toEventRows([event()])
        const [after] = toEventRows([event({ count: 9, firstSeen: '6m', lastSeen: '2026-01-01 10:01:00', lastSeenAge: '1s' })])
        expect(after.key).toBe(before.key)
    })

    it('gives events that look the same different keys', () => {
        const keys = toEventRows([event(), event(), event(), event({ reason: 'Started' })]).map((row) => row.key)
        expect(new Set(keys).size).toBe(4)
    })
})

describe('event fields', () => {
    it('counts an event without a count once', () => {
        expect(eventOccurrences(event({ count: 0 }))).toBe(1)
        expect(eventOccurrences(event({ count: 42 }))).toBe(42)
    })

    it('treats the zero time as no time', () => {
        expect(eventSeenAt(event({ lastSeen: '0001-01-01 00:00:00' }))).toBe('')
        expect(eventSeenAt(event())).toBe('2026-01-01 10:00:00')
    })

    it('recognises warnings', () => {
        expect(isWarningEvent(event({ type: 'Warning' }))).toBe(true)
        expect(isWarningEvent(event({ type: '' }))).toBe(false)
    })
})
