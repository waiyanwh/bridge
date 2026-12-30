import { HardDrive } from 'lucide-react'
import type { PVCInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { InlineAlert } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { phaseTone } from '@/lib/status'
import { isUnbound } from './pvcColumns'
import { accessModeList } from './terms'

interface PVCDetailSheetProps {
    claim: PVCInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The claim has left the list. */
    isGone?: boolean
}

export function PVCDetailSheet({ claim, open, onOpenChange, isGone = false }: PVCDetailSheetProps) {
    if (!claim) return null
    const { name, namespace } = claim

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: <ClaimOverview claim={claim} />,
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="PersistentVolumeClaim" name={name} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Persistent volume claim"
            icon={HardDrive}
            name={name}
            namespace={namespace}
            status={<StatusDot tone={phaseTone(claim.status)} label={claim.status || 'Unknown'} />}
            yaml={{ resourceType: 'pvc' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

function ClaimOverview({ claim }: { claim: PVCInfo }) {
    const unbound = isUnbound(claim)

    return (
        <SheetSections>
            {unbound ? (
                <InlineAlert tone="warning">
                    Waiting for a volume. Some storage classes only create the volume once a pod uses the claim, so a
                    claim that no pod mounts can stay pending. The Events tab shows what this one is waiting for.
                </InlineAlert>
            ) : null}
            {claim.status === 'Lost' ? (
                <InlineAlert tone="danger">
                    The volume this claim was bound to no longer exists. Pods that use the claim cannot mount it.
                </InlineAlert>
            ) : null}

            <DetailSection title="Details">
                <DetailList>
                    {/* Until a claim is bound, the API reports the size that was asked for. */}
                    <DetailItem label={unbound ? 'Requested size' : 'Capacity'}>{claim.capacity}</DetailItem>
                    <DetailItem label="Access modes">{accessModeList(claim.accessModes)}</DetailItem>
                    <DetailItem label="Storage class">
                        {claim.storageClass ? (
                            <span className="font-mono text-[0.8125rem]">{claim.storageClass}</span>
                        ) : (
                            <span className="text-muted-foreground">
                                None. The claim can bind only to a volume that has no storage class either.
                            </span>
                        )}
                    </DetailItem>
                    <DetailItem label="Age">{claim.age}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title="Volume">
                {claim.volumeName ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border bg-surface py-1.5 pl-3 pr-1.5">
                        <span className="min-w-0 py-1 font-mono text-xs [overflow-wrap:anywhere]">{claim.volumeName}</span>
                        <CopyButton value={claim.volumeName} label="Copy volume name" className="shrink-0" />
                    </div>
                ) : (
                    <p className="text-sm text-muted-foreground">Not bound to a volume.</p>
                )}
            </DetailSection>
        </SheetSections>
    )
}
