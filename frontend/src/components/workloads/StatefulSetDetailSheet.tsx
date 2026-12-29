import { Database } from 'lucide-react'
import type { StatefulSetInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { WorkloadLogs } from '@/components/logs'
import { ReplicasCell, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { selectorString } from '@/lib/format'
import { ImageList } from './ImageList'
import { WorkloadActions } from './WorkloadActions'

interface StatefulSetDetailSheetProps {
    statefulSet: StatefulSetInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The stateful set has left the list. */
    isGone?: boolean
}

export function StatefulSetDetailSheet({ statefulSet, open, onOpenChange, isGone = false }: StatefulSetDetailSheetProps) {
    if (!statefulSet) return null
    const { name, namespace, readyCount, desiredCount } = statefulSet

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Replicas">{readyCount} of {desiredCount} ready</DetailItem>
                            <DetailItem label="Age">{statefulSet.age}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Images">
                        <ImageList images={statefulSet.images} />
                    </DetailSection>
                    {/* Only when the API sends it: "None" would claim the stateful set selects no pods. */}
                    {statefulSet.selector ? (
                        <DetailSection title="Pod selector">
                            <KeyValueList entries={statefulSet.selector} />
                        </DetailSection>
                    ) : null}
                </SheetSections>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="StatefulSet" name={name} />,
        },
        {
            value: 'logs',
            label: 'Logs',
            flush: true,
            content: (
                <WorkloadLogs
                    namespace={namespace}
                    selector={selectorString(statefulSet.selector) || undefined}
                    resourceType="statefulset"
                    resourceName={name}
                />
            ),
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Stateful set"
            icon={Database}
            name={name}
            namespace={namespace}
            status={
                <ReplicasCell
                    ready={readyCount}
                    desired={desiredCount}
                    label={desiredCount === 0 ? 'Scaled to zero' : `${readyCount} of ${desiredCount} replicas ready`}
                />
            }
            yaml={{ resourceType: 'statefulsets' }}
            actions={
                <WorkloadActions kind="statefulset" namespace={namespace} name={name} replicas={desiredCount} disabled={isGone} />
            }
            isGone={isGone}
            tabs={tabs}
        />
    )
}
