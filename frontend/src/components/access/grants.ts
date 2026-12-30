import type { BridgeAccessUser } from '@/api'
import type { StatusTone } from '@/lib/status'

/*
 * Pure helpers for team access grants: reading the timestamps the backend sends, turning an
 * expiry into a state with words, the options of the grant form, and hiding credentials in a
 * kubeconfig. Nothing here keeps a kubeconfig or a token.
 */

export const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** The overview counts a grant as "expiring soon" within 24 hours (handlers/dashboard.go); the list draws the same line. */
export const EXPIRING_SOON_MS = 24 * HOUR_MS

/** Kubernetes issues no token for less than this (k8s.MinAccessTokenLifetime), so a grant this close to its end cannot get a new kubeconfig. */
export const MIN_TOKEN_LIFETIME_MS = 10 * MINUTE_MS

/** The janitor removes expired grants at this interval (server.janitorInterval), while Bridge runs and is connected to the cluster. */
export const CLEANUP_INTERVAL_MINUTES = 10

export const GRANT_NOUN = { one: 'access grant', other: 'access grants' }

export const grantKey = (grant: BridgeAccessUser) => `${grant.namespace}/${grant.name}`

/** Name of the secret that holds the token of a grant without expiry. Grants with an expiry have none. */
export const tokenSecretName = (grant: Pick<BridgeAccessUser, 'name'>) => `${grant.name}-token`

// `time.RFC3339` as Go parses it. `Date` alone accepts much more ("2026", "Dec 25"), and what the
// UI calls expired must be what the backend's janitor will act on.
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
// The `bridge.io/created-at` label: a label value cannot contain colons, so the time has dashes.
const LABEL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z$/

/** Milliseconds since the epoch for an RFC 3339 timestamp or a created-at label value; `null` for anything else. */
export function parseGrantTime(value: string | null | undefined): number | null {
    if (!value) return null
    const label = LABEL_TIME.exec(value)
    const text = label ? `${label[1]}T${label[2]}:${label[3]}:${label[4]}Z` : value
    if (!RFC3339.test(text)) return null
    const time = new Date(text).getTime()
    return Number.isNaN(time) ? null : time
}

export type GrantExpiry =
    /** No expiry annotation: the grant lasts until someone revokes it. */
    | { state: 'permanent' }
    /** An annotation that is not a timestamp. Bridge's cleanup leaves such a grant alone. */
    | { state: 'unreadable'; raw: string }
    /** `remaining` is negative once the grant has expired. */
    | { state: 'active' | 'expiring' | 'expired'; at: number; remaining: number }

export function grantExpiry(grant: Pick<BridgeAccessUser, 'expiresAt'>, now: number): GrantExpiry {
    if (!grant.expiresAt) return { state: 'permanent' }
    const at = parseGrantTime(grant.expiresAt)
    if (at === null) return { state: 'unreadable', raw: grant.expiresAt }
    const remaining = at - now
    return { state: remaining <= 0 ? 'expired' : remaining <= EXPIRING_SOON_MS ? 'expiring' : 'active', at, remaining }
}

/** Sort value: expired grants first, then the ones that expire soonest; grants without a usable expiry last. */
export function expirySortValue(grant: Pick<BridgeAccessUser, 'expiresAt'>): number {
    return parseGrantTime(grant.expiresAt) ?? Number.POSITIVE_INFINITY
}

/** `93_784_000` → `1d 2h`. Two units at most and nothing finer than a minute. */
export function formatSpan(ms: number): string {
    const minutes = Math.floor(Math.abs(ms) / MINUTE_MS)
    if (minutes < 1) return '<1m'
    const days = Math.floor(minutes / (24 * 60))
    const hours = Math.floor((minutes % (24 * 60)) / 60)
    const rest = minutes % 60
    if (days >= 365) {
        const years = Math.floor(days / 365)
        return days % 365 > 0 ? `${years}y ${days % 365}d` : `${years}y`
    }
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
    if (hours > 0) return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`
    return `${rest}m`
}

/** Age in the single-unit form the other lists get from the API: `2y`, `9d`, `3h`, `12m`. */
export function formatAge(ms: number): string {
    if (ms >= 365 * DAY_MS) return `${Math.floor(ms / (365 * DAY_MS))}y`
    if (ms >= DAY_MS) return `${Math.floor(ms / DAY_MS)}d`
    if (ms >= HOUR_MS) return `${Math.floor(ms / HOUR_MS)}h`
    if (ms >= MINUTE_MS) return `${Math.floor(ms / MINUTE_MS)}m`
    return '<1m'
}

/** The state in words, with the time left or passed. Colour only ever repeats what this says. */
export function expiryLabel(expiry: GrantExpiry): string {
    switch (expiry.state) {
        case 'permanent':
            return 'Active · no expiry'
        case 'unreadable':
            return 'Expiry unreadable'
        case 'expired':
            return `Expired · ${formatSpan(expiry.remaining)} ago`
        case 'expiring':
            return `Expiring soon · ${formatSpan(expiry.remaining)} left`
        case 'active':
            return `Active · ${formatSpan(expiry.remaining)} left`
    }
}

export function expiryTone(expiry: GrantExpiry): StatusTone {
    switch (expiry.state) {
        case 'permanent':
            return 'info'
        case 'unreadable':
        case 'expiring':
            return 'warning'
        case 'expired':
            return 'danger'
        case 'active':
            return 'success'
    }
}

/* ── The grant form ─────────────────────────────────────────────────────────── */

export const GRANT_NAME_MAX = 63
// With a name of this shape the backend's sanitizeName changes nothing, so the grant is called
// exactly what was typed, and `<name>` is valid as an object name and as a label value.
const GRANT_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/

/** Applies, while typing, the two rewrites the backend would make silently. Both keep the length, so the caret can be kept where it is. */
export function normalizeGrantName(value: string): string {
    return value.toLowerCase().replace(/[\s_]/g, '-')
}

/** The reason `name` cannot be used, or `null`. */
export function validateGrantName(name: string): string | null {
    if (name === '') return 'Enter a name for this grant.'
    if (name.length > GRANT_NAME_MAX) return `Use at most ${GRANT_NAME_MAX} characters. This name has ${name.length}.`
    if (!GRANT_NAME.test(name)) return 'Use lowercase letters, digits and hyphens. Start and end with a letter or digit.'
    return null
}

export interface DurationOption {
    /** Sent as `duration`. `0` means the access never expires. */
    value: string
    label: string
}

export const DURATION_OPTIONS: DurationOption[] = [
    { value: '1h', label: '1 hour' },
    { value: '8h', label: '8 hours' },
    { value: '24h', label: '24 hours' },
    { value: '168h', label: '7 days' },
    { value: '0', label: 'Never' },
]
export const DEFAULT_DURATION = '24h'
export const NO_EXPIRY = '0'

export type AccessLevelId = 'read' | 'write'

export interface AccessLevel {
    id: AccessLevelId
    label: string
    verbs: string[]
}

const READ = ['get', 'list', 'watch']

// One level for the whole grant: the role Bridge creates has a single rule, so every verb applies
// to every selected resource. A per-resource choice would promise something the role cannot do.
export const ACCESS_LEVELS: AccessLevel[] = [
    { id: 'read', label: 'Read only', verbs: READ },
    { id: 'write', label: 'Read and write', verbs: [...READ, 'create', 'update', 'patch', 'delete'] },
]

export interface ResourceOption {
    id: string
    label: string
    /** Resource names as RBAC knows them. All of them live in the API groups the grant's role covers. */
    resources: string[]
    /** Said next to the option when choosing it deserves a second thought. */
    caution?: string
}

// Only resources of the groups the backend puts on the role ("", apps, batch, extensions).
// Ingresses are served from networking.k8s.io and would be granted in name only.
export const RESOURCE_OPTIONS: ResourceOption[] = [
    { id: 'pods', label: 'Pods', resources: ['pods'] },
    { id: 'pod-logs', label: 'Pod logs', resources: ['pods/log'] },
    { id: 'deployments', label: 'Deployments', resources: ['deployments', 'replicasets'] },
    { id: 'statefulsets', label: 'StatefulSets', resources: ['statefulsets'] },
    { id: 'daemonsets', label: 'DaemonSets', resources: ['daemonsets'] },
    { id: 'jobs', label: 'Jobs and CronJobs', resources: ['jobs', 'cronjobs'] },
    { id: 'services', label: 'Services', resources: ['services'] },
    { id: 'configmaps', label: 'ConfigMaps', resources: ['configmaps'] },
    { id: 'pvcs', label: 'Volume claims', resources: ['persistentvolumeclaims'] },
    { id: 'secrets', label: 'Secrets', resources: ['secrets'], caution: 'Reading a secret reveals its values.' },
]

/** The API groups of the single rule on a grant's role, as handlers/access.go writes it. */
export const GRANT_API_GROUPS = ['', 'apps', 'batch', 'extensions']

/** Resource names for the selected options, in the order of the options and without repeats. */
export function resourcesFor(selected: ReadonlySet<string>): string[] {
    return [...new Set(RESOURCE_OPTIONS.filter((option) => selected.has(option.id)).flatMap((option) => option.resources))]
}

/* ── Showing a kubeconfig without its credentials ───────────────────────────── */

export const MASK = '••••••••'

const SECRET_KEYS = 'token|id-token|access-token|refresh-token|client-key-data|client-secret|password'
// `  token: value` at the start of a line, optionally as the first key of a list item.
const SECRET_LINE = new RegExp(`^([\\s-]*["']?(?:${SECRET_KEYS})["']?\\s*:)(.*)$`, 'i')
// The same keys inside a flow mapping or JSON: `{token: value}`, `"token": "value"`.
const SECRET_INLINE = new RegExp(`((?:^|[\\s{,"'])(?:${SECRET_KEYS})["']?\\s*:\\s*)("[^"]*"|'[^']*'|[^\\s,}\\]]+)`, 'gi')
// Service account tokens are JWTs. Anything shaped like one is hidden wherever it appears.
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g

const indentOf = (line: string) => line.length - line.replace(/^[\s-]*/, '').length

/**
 * The kubeconfig with every credential value replaced by {@link MASK}, for showing on screen.
 * Returns `null` when it finds nothing to hide: an unexpected format is then shown not at all
 * rather than in full.
 */
export function maskKubeconfig(kubeconfig: string): string | null {
    const out: string[] = []
    let hidden = 0
    // Column of the key whose value is being skipped; its continuation lines are indented deeper.
    let skipDeeperThan: number | null = null

    for (const line of kubeconfig.split('\n')) {
        if (skipDeeperThan !== null) {
            if (line.trim() === '' || indentOf(line) > skipDeeperThan) continue
            skipDeeperThan = null
        }

        const secret = SECRET_LINE.exec(line)
        if (secret) {
            out.push(`${secret[1]} ${MASK}`)
            hidden++
            skipDeeperThan = indentOf(line)
            continue
        }

        const masked = line
            .replace(SECRET_INLINE, (_match, key: string) => {
                hidden++
                return `${key}${MASK}`
            })
            .replace(JWT, () => {
                hidden++
                return MASK
            })
        out.push(masked)
    }

    return hidden > 0 ? out.join('\n') : null
}

/** File name offered when saving a grant's kubeconfig. The grant name is already limited to safe characters. */
export function kubeconfigFilename(name: string): string {
    return `kubeconfig-${name.replace(/[^a-zA-Z0-9._-]/g, '-') || 'access'}.yaml`
}
