import { phaseTone, type StatusTone } from '@/lib/status'

/** Helm's status words as people read them. Anything Helm adds later is shown as it comes. */
const LABELS: Record<string, string> = {
    deployed: 'Deployed',
    failed: 'Failed',
    'pending-install': 'Pending install',
    'pending-upgrade': 'Pending upgrade',
    'pending-rollback': 'Pending rollback',
    superseded: 'Superseded',
    uninstalling: 'Uninstalling',
    uninstalled: 'Uninstalled',
    unknown: 'Unknown',
}

export function helmStatusLabel(status: string | undefined): string {
    const value = (status ?? '').trim()
    return LABELS[value.toLowerCase()] ?? (value || 'Unknown')
}

/** Tone of a release's current status. */
export function releaseTone(status: string | undefined): StatusTone {
    return phaseTone(status)
}

/**
 * Tone of one revision in a release's history. `superseded` is simply what every older revision
 * becomes after an upgrade, so it is not a warning there.
 */
export function revisionTone(status: string | undefined): StatusTone {
    return (status ?? '').trim().toLowerCase() === 'superseded' ? 'neutral' : phaseTone(status)
}

/**
 * True when Helm has no user-supplied values for the release: the API then sends YAML `null`
 * (or an empty mapping) instead of an empty string.
 */
export function hasNoValues(yaml: string | null | undefined): boolean {
    const text = (yaml ?? '').trim()
    return text === '' || text === 'null' || text === '~' || text === '{}'
}
