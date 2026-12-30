import { useMemo } from 'react'
import { Puzzle } from 'lucide-react'
import type { PrinterColumn } from '@/api'
import { ValueBlock } from '@/components/config'
import { ResourceEvents } from '@/components/events'
import { ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { Tooltip } from '@/components/ui/tooltip'
import { formatDateTime } from '@/lib/format'
import { extraColumns, printerCell, type CustomResource } from './customResourceTable'
import { compileJsonPath } from './jsonPath'
import { toYaml } from './yaml'

interface CRDDetailSheetProps {
    /** The object as the API returned it. */
    resource: CustomResource | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The object has left the list. */
    isGone?: boolean
    group: string
    version: string
    /** The kind's plural resource name, as the API addresses it: `certificates`. */
    resourceType: string
    /** The kind's printer columns. All of them are listed here, including those the table leaves out. */
    columns?: PrinterColumn[]
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function string(value: unknown): string {
    return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

/** Labels and annotations are string maps; anything else in their place is ignored. */
function stringMap(value: unknown): Record<string, string> {
    const entries = Object.entries(record(value)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    return Object.fromEntries(entries)
}

/** Fields every object has, shown by the sheet's header and its Details section. */
const ENVELOPE = new Set(['apiVersion', 'kind', 'metadata'])

/** `spec` first, `status` last, whatever else the kind defines in between. */
function contentFields(resource: CustomResource): string[] {
    const rank = (field: string) => (field === 'spec' ? 0 : field === 'status' ? 2 : 1)
    return Object.keys(resource)
        .filter((field) => !ENVELOPE.has(field))
        .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

const FIELD_TITLE: Record<string, string> = { spec: 'Spec', status: 'Status' }

export function CRDDetailSheet({
    resource,
    open,
    onOpenChange,
    isGone = false,
    group,
    version,
    resourceType,
    columns,
}: CRDDetailSheetProps) {
    if (!resource) return null

    const metadata = record(resource.metadata)
    const name = string(metadata.name)
    const namespace = string(metadata.namespace)
    const kind = string(resource.kind) || 'Custom resource'

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: <Overview resource={resource} group={group} version={version} columns={columns} />,
        },
    ]
    // Events are looked up by namespace; cluster-scoped objects have none to look in.
    if (namespace && string(resource.kind)) {
        tabs.push({
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind={kind} name={name} />,
        })
    }

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind={kind}
            icon={Puzzle}
            name={name}
            namespace={namespace || undefined}
            yaml={{ resourceType, group, version }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

interface OverviewProps {
    resource: CustomResource
    group: string
    version: string
    columns?: PrinterColumn[]
}

function Overview({ resource, group, version, columns }: OverviewProps) {
    const metadata = record(resource.metadata)
    const created = string(metadata.creationTimestamp)
    const deletion = formatDateTime(string(metadata.deletionTimestamp))

    const summary = useMemo(() => {
        const now = Date.now()
        return extraColumns(columns).map((column) => ({
            name: column.name,
            description: column.description,
            cell: printerCell(column, compileJsonPath(column.jsonPath), resource, now),
        }))
    }, [columns, resource])

    const blocks = useMemo(
        () => contentFields(resource).map((field) => ({ field, yaml: toYaml(resource[field]) })),
        [resource],
    )

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="API version" mono>{string(resource.apiVersion) || `${group}/${version}`}</DetailItem>
                    <DetailItem label="Created">{formatDateTime(created)}</DetailItem>
                    {deletion ? <DetailItem label="Being deleted since">{deletion}</DetailItem> : null}
                    {metadata.generation !== undefined ? <DetailItem label="Generation">{string(metadata.generation)}</DetailItem> : null}
                    <DetailItem label="UID" mono>{string(metadata.uid)}</DetailItem>
                </DetailList>
            </DetailSection>

            {summary.length > 0 ? (
                <DetailSection title="Summary">
                    <DetailList>
                        {summary.map(({ name, description, cell }, index) => (
                            // Nothing stops a definition from using a column name twice.
                            <DetailItem key={`${index}/${name}`} label={name}>
                                {cell.text ? <span title={cell.title ?? description}>{cell.text}</span> : null}
                            </DetailItem>
                        ))}
                    </DetailList>
                </DetailSection>
            ) : null}

            <DetailSection title="Labels">
                <KeyValueList entries={stringMap(metadata.labels)} />
            </DetailSection>

            <DetailSection title="Annotations">
                <KeyValueList entries={stringMap(metadata.annotations)} />
            </DetailSection>

            {blocks.length === 0 ? (
                <DetailSection title="Spec">
                    <p className="text-sm text-muted-foreground">This object has no spec and no status.</p>
                </DetailSection>
            ) : blocks.map(({ field, yaml }) => {
                const title = FIELD_TITLE[field] ?? field
                return (
                    <DetailSection
                        key={field}
                        title={title}
                        action={
                            <Tooltip content={`Copy ${title.toLowerCase()} as YAML`} asChild>
                                <CopyButton value={`${yaml}\n`} label={`Copy ${title.toLowerCase()} as YAML`} />
                            </Tooltip>
                        }
                    >
                        <div className="overflow-hidden rounded-md border bg-surface">
                            <ValueBlock value={yaml} label={title} />
                        </div>
                    </DetailSection>
                )
            })}
        </SheetSections>
    )
}
