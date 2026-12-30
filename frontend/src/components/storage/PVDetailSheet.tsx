import { Cylinder } from 'lucide-react'
import type { PVInfo } from '@/api'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { InlineAlert } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { phaseTone } from '@/lib/status'
import { claimReference } from './pvColumns'
import { accessModeList, explained, VOLUME_RECLAIM_MEANING } from './terms'

interface PVDetailSheetProps {
    volume: PVInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The volume has left the list. */
    isGone?: boolean
}

/** What a phase means for whoever has to act on the volume. Bound needs no explanation. */
const STATUS_NOTE: Record<string, { tone: 'info' | 'warning' | 'danger'; text: string }> = {
    Available: { tone: 'info', text: 'Free. No claim uses this volume yet.' },
    Released: {
        tone: 'warning',
        text: 'Its claim was deleted. The volume is not offered to other claims until it is reclaimed or its claim reference is cleared.',
    },
    Failed: { tone: 'danger', text: 'The cluster could not reclaim this volume after its claim was deleted.' },
}

export function PVDetailSheet({ volume, open, onOpenChange, isGone = false }: PVDetailSheetProps) {
    if (!volume) return null
    const note = STATUS_NOTE[volume.status]
    const claim = claimReference(volume)

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Persistent volume"
            icon={Cylinder}
            name={volume.name}
            status={<StatusDot tone={phaseTone(volume.status)} label={volume.status || 'Unknown'} />}
            yaml={{ resourceType: 'pv' }}
            isGone={isGone}
        >
            <SheetSections>
                {note ? <InlineAlert tone={note.tone}>{note.text}</InlineAlert> : null}

                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Capacity">{volume.capacity}</DetailItem>
                        <DetailItem label="Access modes">{accessModeList(volume.accessModes)}</DetailItem>
                        <DetailItem label="Reclaim policy">{explained(volume.reclaimPolicy, VOLUME_RECLAIM_MEANING)}</DetailItem>
                        <DetailItem label="Storage class">
                            {volume.storageClass ? (
                                <span className="font-mono text-[0.8125rem]">{volume.storageClass}</span>
                            ) : null}
                        </DetailItem>
                        <DetailItem label="Age">{volume.age}</DetailItem>
                    </DetailList>
                </DetailSection>

                <DetailSection title="Claim">
                    {claim ? (
                        <DetailList>
                            <DetailItem label="Namespace" mono>{claim.namespace}</DetailItem>
                            <DetailItem label="Name" mono>{claim.name}</DetailItem>
                        </DetailList>
                    ) : (
                        <p className="text-sm text-muted-foreground">No claim is bound to this volume.</p>
                    )}
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
