import type { ProtectionInfo } from '@/api'

const MINUTE_MS = 60_000

/** Choices for how long an unlock lasts, in minutes. The backend accepts 1 to 60. */
export const UNLOCK_MINUTES = [5, 15, 30, 60] as const
export const DEFAULT_UNLOCK_MINUTES = 15

/** Whole minutes until `until`, rounded up, so the last one reads "1 min". 0 when it is over, missing or unreadable. */
export function minutesLeft(until: string | undefined, now: number): number {
    const left = until ? Date.parse(until) - now : 0
    return left > 0 ? Math.ceil(left / MINUTE_MS) : 0
}

/** Milliseconds until {@link minutesLeft} changes. */
export function untilNextMinute(until: string, now: number): number {
    return Date.parse(until) - now - (minutesLeft(until, now) - 1) * MINUTE_MS
}

/** The part of a production name that the default rule of the backend reacts to. */
function matchedRule(contextName: string): string | null {
    const name = contextName.toLowerCase()
    if (name.includes('prod')) return 'prod'
    return /(^|[^\p{L}\p{N}])prd([^\p{L}\p{N}]|$)/u.test(name) ? 'prd' : null
}

/** Says whether a context is protected and why: "Protected · name contains prod". */
export function describeProtection(contextName: string, info: ProtectionInfo, minutes = 0): string {
    if (!info.protected) return 'Not protected'
    const rule = matchedRule(contextName)
    const reason = info.protectedBy === 'user'
        ? 'set by you'
        // With an ordinary name the backend protects a context only because it cannot read the user's settings.
        : rule ? `name contains ${rule}` : 'your settings could not be read'
    return `Protected · ${reason}${minutes > 0 ? ` · unlocked for ${minutes} min` : ''}`
}

/**
 * Whether the typed text confirms the context. A cloud CLI names contexts after long identifiers, so the
 * short name Bridge shows for one counts as well as the full name.
 */
export function confirmsContext(typed: string, contextName: string, title: string): boolean {
    const text = typed.trim()
    return text !== '' && (text === title || text === contextName)
}
