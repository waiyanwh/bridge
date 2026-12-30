import type {
    BridgeAccount,
    BridgeContextMapping,
    BridgeContextMappingsResponse,
    BridgeSession,
    BridgeSessionsResponse,
} from '@/api'
import { describeContext, formatCount, formatDateTime } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

/*
 * The SSO endpoints serialise empty Go slices as `null` and leave empty lists out altogether.
 * Everything below reads them through these accessors, so a session without accounts is an
 * empty list and never a crash.
 */

const NO_SESSIONS: BridgeSession[] = []
const NO_ACCOUNTS: BridgeAccount[] = []
const NO_ROLES: string[] = []
const NO_MAPPINGS: BridgeContextMapping[] = []

export function sessionsOf(data: BridgeSessionsResponse | undefined): BridgeSession[] {
    return data?.sessions ?? NO_SESSIONS
}

export function accountsOf(session: BridgeSession): BridgeAccount[] {
    return session.accounts ?? NO_ACCOUNTS
}

export function rolesOf(account: BridgeAccount): string[] {
    return account.roles ?? NO_ROLES
}

export function mappingsOf(data: BridgeContextMappingsResponse | undefined): BridgeContextMapping[] {
    return data?.mappings ?? NO_MAPPINGS
}

/**
 * The file name Bridge stores a session under (`sanitizeName` in `internal/aws/sso_native.go`):
 * letters, digits, `-` and `_` in lower case, spaces as dashes, everything else dropped.
 * Two names with the same file name are the same session to the backend.
 */
export function sessionFileName(name: string): string {
    return name.replace(/ /g, '-').replace(/[^A-Za-z0-9_-]/g, '').toLowerCase()
}

/** Names the backend can store, sync and delete: no slashes (the name is a URL path segment) and something left after sanitising. */
export const SESSION_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,62}$/

/** `us-east-1`, `ap-southeast-1`, `us-gov-west-1`. */
export const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/

/** Suggestions only: any region that matches `REGION_PATTERN` is accepted. */
export const COMMON_REGIONS = [
    'us-east-1',
    'us-east-2',
    'us-west-2',
    'ca-central-1',
    'eu-west-1',
    'eu-west-2',
    'eu-central-1',
    'eu-north-1',
    'ap-southeast-1',
    'ap-southeast-2',
    'ap-northeast-1',
    'ap-south-1',
    'sa-east-1',
] as const

/** The URL when `value` is an http(s) address, otherwise `null`. Used before handing a link to the browser. */
export function parseHttpUrl(value: string): URL | null {
    try {
        const url = new URL(value)
        return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
    } catch {
        return null
    }
}

/** The start URL without its fragment (the portal adds `#/`), or `null` when it is not an https address. */
export function normaliseStartUrl(value: string): string | null {
    const url = parseHttpUrl(value.trim())
    if (!url || url.protocol !== 'https:') return null
    url.hash = ''
    return url.href
}

export interface EksCluster {
    region: string
    accountId: string
    name: string
}

/** The parts of an EKS cluster ARN, which is what `aws eks update-kubeconfig` names contexts and clusters. */
export function parseEksArn(value: string | undefined): EksCluster | null {
    const match = /^arn:aws[a-z-]*:eks:([a-z0-9-]+):(\d{12}):cluster\/(.+)$/.exec(value ?? '')
    return match ? { region: match[1], accountId: match[2], name: match[3] } : null
}

/** The EKS cluster behind a kubeconfig context, read from its name or its cluster entry. */
export function eksClusterOf(contextName: string, clusterName?: string): EksCluster | null {
    return parseEksArn(contextName) ?? parseEksArn(clusterName)
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** "5 minutes", "3 hours", "12 days": a length of time, rounded down. */
export function formatSpan(milliseconds: number): string {
    const minutes = Math.floor(Math.max(0, milliseconds) / MINUTE)
    if (minutes < 1) return 'less than a minute'
    if (minutes < 60) return formatCount(minutes, { one: 'minute', other: 'minutes' })
    const hours = Math.floor(minutes / 60)
    if (hours < 48) return formatCount(hours, { one: 'hour', other: 'hours' })
    return formatCount(Math.floor(hours / 24), { one: 'day', other: 'days' })
}

/** Milliseconds since the epoch, or `null` for a missing, malformed or Go zero (`0001-01-01`) timestamp. */
export function parseTime(value: string | undefined | null): number | null {
    if (!value) return null
    const time = Date.parse(value)
    return Number.isNaN(time) || time <= 0 ? null : time
}

export interface SessionStatus {
    state: 'signed-in' | 'expiring' | 'expired' | 'signed-out'
    tone: StatusTone
    label: string
    /** When the sign-in ends or ended, as words and as a date, or that it renews itself. Empty when Bridge does not know. */
    detail: string
}

/**
 * The sign-in state of a session. `isLoggedIn` is the truth (Bridge checks the stored token);
 * `tokenExpiry` is the expiry as of the last sync and only used when it agrees with it.
 *
 * `checkedAt` is when Bridge answered. A sign-in that was good then and has run out since is
 * expired; an expiry that had already passed then is left over from before a newer sign-in.
 *
 * A renewable sign-in has no known end, so its `tokenExpiry` is not shown: neither as a countdown
 * nor, once the session has ended, as the time it ended.
 */
export function describeSession(session: BridgeSession, now: number, checkedAt: number): SessionStatus {
    if (session.isLoggedIn && session.renewable) {
        return { state: 'signed-in', tone: 'success', label: 'Signed in', detail: 'Renews automatically' }
    }
    if (!session.isLoggedIn && session.sessionEnded) {
        return { state: 'expired', tone: 'danger', label: 'Sign-in expired', detail: 'The IAM Identity Center session ended' }
    }
    const expiry = parseTime(session.tokenExpiry)
    const at = formatDateTime(session.tokenExpiry)
    const ranOutSince = expiry !== null && expiry > checkedAt && expiry <= now
    if (session.isLoggedIn && !ranOutSince) {
        if (expiry === null || expiry <= now) return { state: 'signed-in', tone: 'success', label: 'Signed in', detail: '' }
        const left = expiry - now
        const detail = `Sign-in ends in ${formatSpan(left)} (${at})`
        if (left < HOUR) return { state: 'expiring', tone: 'warning', label: 'Expires soon', detail }
        return { state: 'signed-in', tone: 'success', label: 'Signed in', detail }
    }
    if (expiry !== null && expiry <= now) {
        return { state: 'expired', tone: 'danger', label: 'Sign-in expired', detail: `Ended ${formatSpan(now - expiry)} ago (${at})` }
    }
    return { state: 'signed-out', tone: 'neutral', label: 'Not signed in', detail: '' }
}

/** For a sign-in that still works but was made before Bridge could renew them: how to get one that renews itself. */
export function renewalHint(session: BridgeSession, status: SessionStatus): string {
    const signedIn = status.state === 'signed-in' || status.state === 'expiring'
    return signedIn && !session.renewable ? 'Sign in once more and Bridge renews this sign-in by itself from then on.' : ''
}

/** The clusters of some mappings as one phrase: "production, staging and 12 more". */
export function clusterNames(mappings: BridgeContextMapping[], max = 5): string {
    const names = mappings.slice(0, max).map((mapping) => describeContext(mapping.contextName, mapping.clusterName).title)
    const rest = mappings.length - names.length
    return rest > 0 ? `${names.join(', ')} and ${rest} more` : names.join(', ')
}

/** Mappings that take their role from `sessionName`. */
export function mappingsOfSession(mappings: BridgeContextMapping[], sessionName: string): BridgeContextMapping[] {
    return mappings.filter((mapping) => mapping.sessionName === sessionName)
}
