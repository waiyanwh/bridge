/*
 * How an open detail sheet is kept in the browser's history. The URL names the object, so it can be
 * reloaded, shared and left with Back; the history entry's state says how it got there.
 */

/** Search parameter with the key of the object whose sheet is open. */
export const DETAIL_PARAM = 'open'

export interface DetailOrigin {
    /** Kubernetes context and namespace the object was opened in. A key only means something there. */
    context: string
    namespace: string
    /** Parameter whose sheet this entry was pushed for, or null when it was opened from a link. */
    pushed: string | null
}

/** Reads what {@link withOrigin} stored. Null for an entry nobody marked: a pasted link, a bookmark. */
export function readOrigin(state: unknown): DetailOrigin | null {
    const detail = state && typeof state === 'object' ? (state as { detail?: unknown }).detail : undefined
    if (!detail || typeof detail !== 'object') return null
    const { context, namespace, pushed } = detail as Record<string, unknown>
    if (typeof context !== 'string' || typeof namespace !== 'string') return null
    return { context, namespace, pushed: typeof pushed === 'string' ? pushed : null }
}

export function withOrigin(state: unknown, detail: DetailOrigin): object {
    return { ...(state && typeof state === 'object' ? state : {}), detail }
}

/** `search` with one parameter set, or removed when `value` is null. The other parameters stay. */
export function withParam(search: string, name: string, value: string | null): string {
    const params = new URLSearchParams(search)
    if (value === null) params.delete(name)
    else params.set(name, value)
    // A slash is allowed in a query, and keys such as `payments/api` read better with it.
    const text = params.toString().replace(/%2F/g, '/')
    return text ? `?${text}` : ''
}
