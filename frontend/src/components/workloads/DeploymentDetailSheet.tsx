import { Layers } from 'lucide-react'
import type { DeploymentInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { WorkloadLogs } from '@/components/logs'
import { ReplicasCell, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { selectorString } from '@/lib/format'
import { ImageList } from './ImageList'
import { WorkloadActions } from './WorkloadActions'

interface DeploymentDetailSheetProps {
    deployment: DeploymentInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The deployment has left the list. */
    isGone?: boolean
}

export function DeploymentDetailSheet({ deployment, open, onOpenChange, isGone = false }: DeploymentDetailSheetProps) {
    if (!deployment) return null
    const { name, namespace, readyCount, desiredCount } = deployment

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Replicas">{readyCount} of {desiredCount} ready</DetailItem>
                            <DetailItem label="Age">{deployment.age}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Images">
                        <ImageList images={deployment.images} />
                    </DetailSection>
                    <DetailSection title="Pod selector">
                        <KeyValueList entries={deployment.selector} />
                    </DetailSection>
                </SheetSections>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="Deployment" name={name} />,
        },
        {
            value: 'logs',
            label: 'Logs',
            flush: true,
            content: (
                <WorkloadLogs
                    namespace={namespace}
                    selector={selectorString(deployment.selector) || undefined}
                    resourceType="deployment"
                    resourceName={name}
                />
            ),
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Deployment"
            icon={Layers}
            name={name}
            namespace={namespace}
            status={
                <ReplicasCell
                    ready={readyCount}
                    desired={desiredCount}
                    label={desiredCount === 0 ? 'Scaled to zero' : `${readyCount} of ${desiredCount} replicas ready`}
                />
            }
            yaml={{ resourceType: 'deployments' }}
            actions={
                <WorkloadActions kind="deployment" namespace={namespace} name={name} replicas={desiredCount} disabled={isGone} />
            }
            isGone={isGone}
            tabs={tabs}
        />
    )
}
