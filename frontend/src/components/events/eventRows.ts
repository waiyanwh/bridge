import type { EventInfo } from '@/api'

/** An event with what a list needs on top: a key (the API sends no id) and the namespace of its object. */
export interface EventRow extends EventInfo {
    key: string
    namespace: string
}

/** `Pod/api-7d9f`, the form kubectl accepts. */
export const eventObject = (event: EventInfo) => `${event.objectKind}/${event.objectName}`

export const isWarningEvent = (event: EventInfo) => (event.type ?? '').toLowerCase() === 'warning'

/** Events recorded through the newer events API report a count of 0 for something that happened once. */
export const eventOccurrences = (event: EventInfo) => Math.max(event.count ?? 0, 1)

/** When the event last happened, or `''`: the API sends the zero time for events without a timestamp. */
export const eventSeenAt = (event: EventInfo) => (event.lastSeen && !event.lastSeen.startsWith('0001-') ? event.lastSeen : '')

/** `5m` → `5m ago`; `''` stays empty. */
export const eventAge = (age: string | undefined) => (age ? `${age} ago` : '')

/**
 * Gives every event a key built from what stays the same between refreshes. Counts and ages do not,
 * so they are left out; events that are alike in everything else are numbered.
 */
export function toEventRows(events: EventInfo[]): EventRow[] {
    const seen = new Map<string, number>()
    return events.map((event) => {
        const identity = `${event.objectNs}/${eventObject(event)}/${event.type}/${event.reason}/${event.message}`
        const repeat = seen.get(identity) ?? 0
        seen.set(identity, repeat + 1)
        return { ...event, key: repeat === 0 ? identity : `${identity}#${repeat}`, namespace: event.objectNs }
    })
}
