import { useState } from 'react'
import type { ResourceReference } from '@/api'
import { Button } from '@/components/ui/button'
import { InlineAlert } from '@/components/ui/state'
import { formatNumber } from '@/lib/format'

/** Rows shown before the reader asks for the rest. A ConfigMap mounted by a daemon set is used by a pod on every node. */
const COLLAPSED_ROWS = 8

/** Kinds as a person says them: in a row, and in a sentence. */
const KIND_LABEL: Record<string, { one: string; many: string }> = {
    Deployment: { one: 'Deployment', many: 'deployments' },
    StatefulSet: { one: 'Stateful set', many: 'stateful sets' },
    DaemonSet: { one: 'Daemon set', many: 'daemon sets' },
    CronJob: { one: 'Cron job', many: 'cron jobs' },
    Ingress: { one: 'Ingress', many: 'ingresses' },
    ServiceAccount: { one: 'Service account', many: 'service accounts' },
    Pod: { one: 'Pod', many: 'pods' },
}

/** Workloads first: they are the cause, their pods the consequence. */
const KIND_ORDER = Object.keys(KIND_LABEL)

function kindRank(kind: string): number {
    const index = KIND_ORDER.indexOf(kind)
    return index === -1 ? KIND_ORDER.length : index
}

interface ReferencedByProps {
    references: ResourceReference[]
    /** Kinds the API could not look through. */
    unchecked: string[]
    /** What is being referenced, for the empty text. */
    what: 'config map' | 'secret'
}

/** What the API looks through, unless it reports a kind as unchecked. */
const SEARCHED: Record<ReferencedByProps['what'], string[]> = {
    'config map': ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Pod'],
    secret: ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Ingress', 'ServiceAccount', 'Pod'],
}

/** `['Pod', 'CronJob']` → `cron jobs and pods`. */
function listKinds(kinds: string[]): string {
    const names = [...kinds].sort((a, b) => kindRank(a) - kindRank(b)).map((kind) => KIND_LABEL[kind]?.many ?? kind)
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** The workloads, ingresses and service accounts of the namespace that use a ConfigMap or Secret. */
export function ReferencedBy({ references, unchecked, what }: ReferencedByProps) {
    const [showAll, setShowAll] = useState(false)

    const sorted = [...references].sort(
        (a, b) => kindRank(a.kind) - kindRank(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true }),
    )
    const uncheckedNote = unchecked.length > 0 ? (
        <InlineAlert tone="warning">
            Could not check: {listKinds(unchecked)}. You may not be allowed to list them.
        </InlineAlert>
    ) : null

    if (sorted.length === 0) {
        const checked = SEARCHED[what].filter((kind) => !unchecked.includes(kind))
        return (
            <div className="space-y-3">
                {uncheckedNote}
                {checked.length > 0 ? (
                    <div className="space-y-1 text-sm">
                        <p>Bridge found nothing that uses this {what}.</p>
                        <p className="text-muted-foreground">
                            It checked the {listKinds(checked)} of this namespace. Other kinds, such as custom
                            resources, may still refer to it.
                        </p>
                    </div>
                ) : null}
            </div>
        )
    }

    const visible = showAll ? sorted : sorted.slice(0, COLLAPSED_ROWS)
    const hidden = sorted.length - visible.length

    return (
        <div className="space-y-2">
            {uncheckedNote}
            <ul className="divide-y rounded-md border bg-surface">
                {visible.map((reference) => (
                    <li key={`${reference.kind}/${reference.name}`} className="flex items-baseline gap-3 px-3 py-2">
                        <span className="w-28 shrink-0 text-xs text-muted-foreground">
                            {KIND_LABEL[reference.kind]?.one ?? reference.kind}
                        </span>
                        <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">{reference.name}</span>
                    </li>
                ))}
            </ul>
            {hidden > 0 ? (
                <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                    Show {formatNumber(hidden)} more
                </Button>
            ) : null}
        </div>
    )
}
