import type { EventInfo } from '@/api'

export interface WarningRow {
    /** Stays the same between refreshes, so a row is not rebuilt every time its age changes. */
    key: string
    event: EventInfo
    /** `Pod/api-7d9f`. */
    object: string
    /** When it was last seen, or `''`: the API sends the year 1 for events without a timestamp. */
    seenAt: string
}

const seenAt = (event: EventInfo) => (event.lastSeen && !event.lastSeen.startsWith('0001-') ? event.lastSeen : '')

/** The `limit` most recent events, newest first, those without a time last. */
export function newestWarnings(events: EventInfo[], limit: number): WarningRow[] {
    // The timestamps share one format and time zone, so text order is time order. Parsing them would
    // not be safe: `2026-12-01 09:30:00` is not an ISO date, and some webviews refuse it.
    const newest = [...events]
        .sort((a, b) => (seenAt(a) === seenAt(b) ? 0 : seenAt(a) < seenAt(b) ? 1 : -1))
        .slice(0, limit)

    const repeats = new Map<string, number>()
    return newest.map((event) => {
        const object = `${event.objectKind}/${event.objectName}`
        const identity = [event.objectNs, object, event.reason, event.message].join('\n')
        const repeat = repeats.get(identity) ?? 0
        repeats.set(identity, repeat + 1)
        return { key: `${identity}\n${repeat}`, event, object, seenAt: seenAt(event) }
    })
}
