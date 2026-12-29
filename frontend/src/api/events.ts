import { request } from './client'

export interface EventInfo {
    type: string
    reason: string
    objectKind: string
    objectName: string
    objectNs: string
    message: string
    count: number
    /** An age (`5m`), unlike `lastSeen`. */
    firstSeen: string
    /** `2006-01-02 15:04:05` in Bridge's time zone; year 0001 when the event has no timestamp. */
    lastSeen: string
    lastSeenAge: string
    sourceComponent: string
}

export interface EventsResponse {
    events: EventInfo[]
    namespace: string
    count: number
}

export function fetchEvents(
    namespace: string = 'default',
    fieldSelector?: string,
    signal?: AbortSignal,
): Promise<EventsResponse> {
    return request('/events', {
        query: { namespace, fieldSelector: fieldSelector || undefined },
        signal,
        fallback: "Couldn't load events.",
    })
}
