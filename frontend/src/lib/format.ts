const numberFormat = new Intl.NumberFormat('en')
const pluralRules = new Intl.PluralRules('en')

export interface Noun {
    one: string
    other: string
}

/** `1500` → `1,500`. */
export function formatNumber(value: number): string {
    return numberFormat.format(value)
}

/** `formatCount(1, { one: 'pod', other: 'pods' })` → `1 pod`; `1500` → `1,500 pods`. */
export function formatCount(value: number, noun: Noun): string {
    return `${formatNumber(value)} ${pluralRules.select(value) === 'one' ? noun.one : noun.other}`
}

const AGE_UNIT_SECONDS: Record<string, number> = {
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
    w: 604800,
    y: 31536000,
}

/**
 * Seconds represented by an age string from the API (`45s`, `12m`, `3h`, `9d`, `2y`).
 * Unknown input sorts first rather than throwing.
 */
export function ageToSeconds(age: string | undefined): number {
    if (!age) return 0
    let total = 0
    let matched = false
    for (const [, amount, unit] of age.matchAll(/(\d+)\s*([smhdwy])/g)) {
        total += Number(amount) * AGE_UNIT_SECONDS[unit]
        matched = true
    }
    return matched ? total : 0
}

/** Sorts newest first when used as an ascending comparator on age strings. */
export function compareAge(a: string | undefined, b: string | undefined): number {
    return ageToSeconds(a) - ageToSeconds(b)
}

/** `registry.example.com/team/api@sha256:…` → `api`; `nginx:1.27` → `nginx:1.27`. */
export function shortImageName(image: string): string {
    const withoutDigest = image.split('@')[0]
    return withoutDigest.split('/').pop() || image
}

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** An API timestamp in the reader's locale and time zone, or `''` when it is missing or malformed. */
export function formatDateTime(value: string | undefined | null): string {
    if (!value) return ''
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? '' : dateTimeFormat.format(date)
}

/** `{ app: 'web', tier: 'api' }` → `app=web,tier=api`, the form label selectors take in the API. */
export function selectorString(selector: Record<string, string> | undefined | null): string {
    return Object.entries(selector ?? {}).map(([key, value]) => `${key}=${value}`).join(',')
}

export interface ContextLabel {
    /** The name to show: the cluster, where the context name is a generated identifier. */
    title: string
    /** Where it lives (provider, region, account), or `''` when the name says nothing more. */
    detail: string
}

/**
 * A readable label for a kubeconfig context. Cloud CLIs name contexts after resource identifiers
 * (`arn:aws:eks:region:account:cluster/name`), which puts the one part people recognise at the
 * end, exactly where a narrow sidebar cuts it off.
 */
export function describeContext(name: string, cluster?: string): ContextLabel {
    const eks = /^arn:aws[\w-]*:eks:([^:]+):(\d+):cluster\/(.+)$/.exec(name)
    if (eks) return { title: eks[3], detail: `EKS · ${eks[1]} · ${eks[2]}` }

    const eksctl = /^(.+)@(.+)\.([a-z0-9-]+)\.eksctl\.io$/.exec(name)
    if (eksctl) return { title: eksctl[2], detail: `EKS · ${eksctl[3]} · ${eksctl[1]}` }

    const gke = /^gke_([^_]+)_([^_]+)_(.+)$/.exec(name)
    if (gke) return { title: gke[3], detail: `GKE · ${gke[2]} · ${gke[1]}` }

    // A hand-written context name is already what its owner calls it; the cluster adds detail only if it differs.
    const clusterLabel = cluster && cluster !== name ? describeContext(cluster).title : ''
    return { title: name, detail: clusterLabel === name ? '' : clusterLabel }
}
