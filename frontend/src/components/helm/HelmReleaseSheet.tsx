import { useState } from 'react'
import { Download, FileCode2, History, Package } from 'lucide-react'
import type { HelmReleaseInfo, HelmRevisionInfo } from '@/api'
import { QueryBoundary, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { toast } from '@/components/ui/toast'
import { useHelmRelease, useHelmReleaseHistory, useHelmReleaseValues } from '@/hooks'
import { formatCount, formatNumber } from '@/lib/format'
import { saveTextFile } from '@/lib/shell'
import { hasNoValues, helmStatusLabel, releaseTone, revisionTone } from './helmStatus'

interface HelmReleaseSheetProps {
    release: HelmReleaseInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The release has left the list: it was uninstalled. */
    isGone?: boolean
}

const TIME_HINT = 'Time on the machine that runs Bridge'

export function HelmReleaseSheet({ release, open, onOpenChange, isGone = false }: HelmReleaseSheetProps) {
    if (!release) return null
    // Each tab loads its own data and only while it is shown; a release that is gone has nothing left to ask for.
    const enabled = open && !isGone

    const tabs: ResourceSheetTab[] = [
        { value: 'overview', label: 'Overview', content: <ReleaseOverview release={release} enabled={enabled} isGone={isGone} /> },
        { value: 'values', label: 'Values', flush: true, content: <ReleaseValues release={release} enabled={enabled} isGone={isGone} /> },
        { value: 'history', label: 'History', content: <ReleaseHistory release={release} enabled={enabled} isGone={isGone} /> },
    ]

    // No Edit YAML: a release is not one Kubernetes object, and its stored form holds every value it was installed with.
    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Helm release"
            icon={Package}
            name={release.name}
            namespace={release.namespace}
            status={<StatusDot tone={releaseTone(release.status)} label={helmStatusLabel(release.status)} />}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

interface TabProps {
    release: HelmReleaseInfo
    enabled: boolean
    isGone: boolean
}

/** Stands in for data that was never loaded and cannot be any more, where a skeleton would wait forever. */
function GoneNote({ what }: { what: string }) {
    return <p className="text-sm text-muted-foreground">The release was uninstalled before its {what} were loaded.</p>
}

function ReleaseOverview({ release, enabled, isGone }: TabProps) {
    const detail = useHelmRelease(release.namespace, release.name, enabled, release.revision)

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Chart" mono>{release.chart}</DetailItem>
                    <DetailItem label="Chart version" mono>{release.chartVersion}</DetailItem>
                    <DetailItem label="App version" mono>{release.appVersion}</DetailItem>
                    <DetailItem label="Revision">{formatNumber(release.revision)}</DetailItem>
                    <DetailItem label="Last deployed">
                        {release.updated ? <span className="tabular-nums" title={TIME_HINT}>{release.updated}</span> : null}
                    </DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title="Notes">
                {isGone && detail.data === undefined ? <GoneNote what="notes" /> : (
                    <QueryBoundary
                        query={detail}
                        what="release notes"
                        skeleton={<Skeleton className="h-24 w-full" aria-label="Loading release notes" />}
                    >
                        {(data) => data.notes?.trim() ? (
                            <pre className="whitespace-pre-wrap rounded-lg border bg-surface p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere]">
                                {data.notes.trim()}
                            </pre>
                        ) : (
                            <p className="text-sm text-muted-foreground">The chart has no notes for this release.</p>
                        )}
                    </QueryBoundary>
                )}
            </DetailSection>
        </SheetSections>
    )
}

const LINE_NOUN = { one: 'line', other: 'lines' }

function ReleaseValues({ release, enabled, isGone }: TabProps) {
    const values = useHelmReleaseValues(release.namespace, release.name, enabled, release.revision)

    if (isGone && values.data === undefined) return <div className="p-5"><GoneNote what="values" /></div>

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <QueryBoundary
                query={values}
                what="release values"
                skeleton={(
                    <div className="space-y-2 p-5" aria-busy="true" aria-label="Loading release values">
                        <Skeleton className="h-4 w-1/3" />
                        <Skeleton className="h-4 w-1/2" />
                        <Skeleton className="h-4 w-2/5" />
                        <Skeleton className="h-4 w-1/4" />
                    </div>
                )}
            >
                {(data) => hasNoValues(data.values) ? (
                    <EmptyState
                        size="sm"
                        icon={FileCode2}
                        title="No user-supplied values"
                        description="This release runs on the chart's default values."
                    />
                ) : (
                    <ValuesDocument name={release.name} yaml={data.values} />
                )}
            </QueryBoundary>
        </div>
    )
}

function ValuesDocument({ name, yaml }: { name: string; yaml: string }) {
    const [saving, setSaving] = useState(false)
    const text = yaml.replace(/\n+$/, '')
    const lineCount = text.split('\n').length

    const save = () => {
        setSaving(true)
        // Only the reason for a failure is reported. The values themselves never go into a message or a log.
        saveTextFile(`${name}-values.yaml`, `${text}\n`, 'application/yaml')
            .catch((cause: Error) => toast.error("Couldn't save the values", { description: cause.message }))
            .finally(() => setSaving(false))
    }

    return (
        <>
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-5 py-2">
                <p className="min-w-0 text-xs text-muted-foreground">
                    <span className="tabular-nums">{formatCount(lineCount, LINE_NOUN)}</span> of values supplied by whoever installed
                    the release. They can contain credentials.
                </p>
                <div className="flex shrink-0 items-center gap-1">
                    <CopyButton value={() => `${text}\n`} variant="outline">Copy</CopyButton>
                    <Button variant="outline" size="sm" onClick={save} loading={saving}>
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        Save
                    </Button>
                </div>
            </div>
            <pre
                tabIndex={0}
                aria-label={`Values of release ${name}`}
                className="min-h-0 flex-1 overflow-auto overscroll-contain bg-background px-5 py-3 font-mono text-xs leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                {text}
            </pre>
        </>
    )
}

const REVISION_NOUN = { one: 'revision', other: 'revisions' }
/** Helm keeps ten revisions unless told otherwise; a release configured to keep all of them can have hundreds. */
const HISTORY_PAGE = 30

function ReleaseHistory({ release, enabled, isGone }: TabProps) {
    const history = useHelmReleaseHistory(release.namespace, release.name, enabled)
    const [limit, setLimit] = useState(HISTORY_PAGE)

    if (isGone && history.data === undefined) return <GoneNote what="revisions" />

    return (
        <QueryBoundary query={history} what="release history">
            {(data) => {
                // The API returns revisions in no promised order.
                const revisions = [...(data.history ?? [])].sort((a, b) => b.revision - a.revision)
                if (revisions.length === 0) {
                    return (
                        <EmptyState
                            size="sm"
                            icon={History}
                            title="No revisions recorded"
                            description="Helm has no stored history for this release."
                        />
                    )
                }
                const shown = revisions.slice(0, limit)
                const hidden = revisions.length - shown.length
                return (
                    <div className="space-y-3">
                        <p className="text-sm text-muted-foreground">{formatCount(revisions.length, REVISION_NOUN)}, newest first</p>
                        <ol className="divide-y rounded-lg border bg-surface">
                            {shown.map((revision) => (
                                <RevisionRow key={revision.revision} revision={revision} current={revision.revision === release.revision} />
                            ))}
                        </ol>
                        {hidden > 0 ? (
                            <div className="flex justify-center">
                                <Button variant="outline" size="sm" onClick={() => setLimit((current) => current + HISTORY_PAGE)}>
                                    Show {formatNumber(Math.min(HISTORY_PAGE, hidden))} more
                                    <span className="text-muted-foreground">({formatNumber(hidden)} not shown)</span>
                                </Button>
                            </div>
                        ) : null}
                    </div>
                )
            }}
        </QueryBoundary>
    )
}

function RevisionRow({ revision, current }: { revision: HelmRevisionInfo; current: boolean }) {
    const versions = [revision.chart, revision.appVersion ? `app ${revision.appVersion}` : ''].filter(Boolean).join(' · ')
    return (
        <li className="px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-sm font-medium tabular-nums">Revision {formatNumber(revision.revision)}</span>
                {current ? <Badge variant="secondary" className="shrink-0">Current</Badge> : null}
                <StatusDot tone={revisionTone(revision.status)} label={helmStatusLabel(revision.status)} className="min-w-0" />
                {revision.updated ? (
                    <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" title={TIME_HINT}>
                        {revision.updated}
                    </span>
                ) : null}
            </div>
            {revision.description ? (
                <p className="mt-1 text-sm [overflow-wrap:anywhere]">{revision.description}</p>
            ) : null}
            {versions ? (
                <p className="mt-0.5 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{versions}</p>
            ) : null}
        </li>
    )
}
