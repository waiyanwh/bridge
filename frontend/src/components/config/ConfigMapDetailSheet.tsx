import { useMemo } from 'react'
import { FileCog } from 'lucide-react'
import type { ConfigMapDetailResponse } from '@/api'
import { QueryBoundary, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { Tooltip } from '@/components/ui/tooltip'
import { useConfigMapDetail } from '@/hooks'
import { formatCount } from '@/lib/format'
import type { ConfigMapInfo } from '@/types'
import { byteLength, formatBytes, sortedKeys } from './bytes'
import { BinaryNote } from './BinaryNote'
import { GoneNote } from './GoneNote'
import { ReferencedBy } from './ReferencedBy'
import { ValueBlock } from './ValueBlock'

interface ConfigMapDetailSheetProps {
    configMap: ConfigMapInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The config map has left the list. */
    isGone?: boolean
}

const KEY_NOUN = { one: 'key', other: 'keys' }

export function ConfigMapDetailSheet({ configMap, open, onOpenChange, isGone = false }: ConfigMapDetailSheetProps) {
    const namespace = configMap?.namespace ?? ''
    const name = configMap?.name ?? ''
    // The list carries no values; they come with the detail.
    const detail = useConfigMapDetail(namespace, name, open && Boolean(configMap) && !isGone)

    if (!configMap) return null

    // Nothing more is requested once it is gone, so what has not arrived by then never will.
    const neverLoaded = isGone && detail.data === undefined && !detail.isFetching
    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: neverLoaded ? <GoneNote>Its data was not loaded before it was deleted.</GoneNote> : (
                <QueryBoundary query={detail} what="config map details">
                    {(data) => <ConfigMapOverview configMap={data} />}
                </QueryBoundary>
            ),
        },
        {
            value: 'used-by',
            label: 'Used by',
            content: neverLoaded ? <GoneNote>What used it was not looked up before it was deleted.</GoneNote> : (
                <QueryBoundary query={detail} what="what uses this config map">
                    {(data) => (
                        <ReferencedBy key={`${data.namespace}/${data.name}`} references={data.referencedBy} unchecked={data.unchecked} what="config map" />
                    )}
                </QueryBoundary>
            ),
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Config map"
            icon={FileCog}
            name={configMap.name}
            namespace={configMap.namespace}
            yaml={{ resourceType: 'configmaps' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

function ConfigMapOverview({ configMap }: { configMap: ConfigMapDetailResponse }) {
    const { data, binaryData } = configMap
    const entries = useMemo(() => {
        // A key is in one of the two, never in both. Of a binary value only the size is known here.
        const binarySizes = new Map((binaryData ?? []).map(({ key, size }) => [key, size]))
        return sortedKeys([...Object.keys(data ?? {}), ...binarySizes.keys()]).map((key) => {
            const binarySize = binarySizes.get(key)
            if (binarySize !== undefined) return { key, value: null, bytes: binarySize }
            const value = data?.[key] ?? ''
            return { key, value, bytes: byteLength(value) }
        })
    }, [data, binaryData])
    const totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Keys">{entries.length}</DetailItem>
                    <DetailItem label="Total size">
                        <span className="tabular-nums">{formatBytes(totalBytes)}</span>
                    </DetailItem>
                    <DetailItem label="Age">{configMap.age}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection
                title="Data"
                action={entries.length > 0 ? (
                    <span className="text-xs tabular-nums text-muted-foreground">{formatCount(entries.length, KEY_NOUN)}</span>
                ) : undefined}
            >
                {entries.length === 0 ? (
                    <p className="text-sm text-muted-foreground">This config map has no data.</p>
                ) : (
                    <ul className="space-y-2">
                        {entries.map(({ key, value, bytes }) => (
                            <li key={key} className="overflow-hidden rounded-md border bg-surface">
                                <div className="flex items-center justify-between gap-2 border-b bg-muted/40 py-1 pl-3 pr-1.5">
                                    <span className="min-w-0 py-1.5 font-mono text-xs font-medium [overflow-wrap:anywhere]">{key}</span>
                                    <div className="flex shrink-0 items-center gap-1">
                                        <span className="text-xs tabular-nums text-muted-foreground">{formatBytes(bytes)}</span>
                                        {value !== null ? (
                                            <Tooltip content="Copy value" asChild>
                                                <CopyButton value={value} label={`Copy value of ${key}`} disabled={value === ''} />
                                            </Tooltip>
                                        ) : null}
                                    </div>
                                </div>
                                {value !== null
                                    ? <ValueBlock value={value} label={`Value of ${key}`} />
                                    : <BinaryNote size={bytes}>Its content is only in the YAML.</BinaryNote>}
                            </li>
                        ))}
                    </ul>
                )}
            </DetailSection>
        </SheetSections>
    )
}
