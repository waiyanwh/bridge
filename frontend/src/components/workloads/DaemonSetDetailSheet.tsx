import { Grid3X3 } from 'lucide-react'
import type { DaemonSetInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { WorkloadLogs } from '@/components/logs'
import { ReplicasCell, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { selectorString } from '@/lib/format'
import { ImageList } from './ImageList'
import { WorkloadActions } from './WorkloadActions'

interface DaemonSetDetailSheetProps {
    daemonSet: DaemonSetInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The daemon set has left the list. */
    isGone?: boolean
}

export function DaemonSetDetailSheet({ daemonSet, open, onOpenChange, isGone = false }: DaemonSetDetailSheetProps) {
    if (!daemonSet) return null
    const { name, namespace, desired, ready } = daemonSet

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Desired pods">{desired}</DetailItem>
                            <DetailItem label="Current pods">{daemonSet.current}</DetailItem>
                            <DetailItem label="Ready pods">{ready}</DetailItem>
                            <DetailItem label="Available pods">{daemonSet.available}</DetailItem>
                            <DetailItem label="Age">{daemonSet.age}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Images">
                        <ImageList images={daemonSet.images} />
                    </DetailSection>
                    {/* Selectors are shown only when the API sends them: "None" would claim it runs on every node. */}
                    {daemonSet.nodeSelector ? (
                        <DetailSection title="Node selector">
                            <KeyValueList entries={daemonSet.nodeSelector} />
                        </DetailSection>
                    ) : null}
                    {daemonSet.selector ? (
                        <DetailSection title="Pod selector">
                            <KeyValueList entries={daemonSet.selector} />
                        </DetailSection>
                    ) : null}
                </SheetSections>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="DaemonSet" name={name} />,
        },
        {
            value: 'logs',
            label: 'Logs',
            flush: true,
            content: (
                <WorkloadLogs
                    namespace={namespace}
                    selector={selectorString(daemonSet.selector) || undefined}
                    resourceType="daemonset"
                    resourceName={name}
                />
            ),
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Daemon set"
            icon={Grid3X3}
            name={name}
            namespace={namespace}
            status={
                <ReplicasCell
                    ready={ready}
                    desired={desired}
                    label={desired === 0 ? 'Scheduled on no nodes' : `${ready} of ${desired} pods ready`}
                />
            }
            yaml={{ resourceType: 'daemonsets' }}
            // No `replicas`: a daemon set cannot be scaled, only restarted.
            actions={<WorkloadActions kind="daemonset" namespace={namespace} name={name} disabled={isGone} />}
            isGone={isGone}
            tabs={tabs}
        />
    )
}
