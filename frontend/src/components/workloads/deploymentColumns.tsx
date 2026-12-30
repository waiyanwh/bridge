import type { DeploymentInfo } from '@/api'
import { ageColumn, ImagesCell, nameColumn, ReplicasCell, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'

/* How a deployment is listed, shared by every table of deployments. */

export const DEPLOYMENT_NOUN = { one: 'deployment', other: 'deployments' }
export const deploymentKey = (deployment: DeploymentInfo) => `${deployment.namespace}/${deployment.name}`
export const deploymentSearchText = (deployment: DeploymentInfo) =>
    `${deployment.name} ${deployment.namespace} ${deployment.images.join(' ')}`
export const deploymentRowLabel = (deployment: DeploymentInfo) => `Open details for deployment ${deployment.name}`

/** Replicas still missing; sorting by it brings the deployments that need attention to the top. */
const missingReplicas = (deployment: DeploymentInfo) => deployment.desiredCount - deployment.readyCount

export const deploymentColumns: Column<DeploymentInfo>[] = [
    nameColumn<DeploymentInfo>(),
    {
        key: 'ready',
        header: 'Ready',
        width: '7rem',
        sortable: true,
        sortingFn: (a, b) => missingReplicas(b) - missingReplicas(a) || a.desiredCount - b.desiredCount,
        title: (deployment) => `${deployment.readyCount} of ${deployment.desiredCount} replicas ready`,
        render: (deployment) => <ReplicasCell ready={deployment.readyCount} desired={deployment.desiredCount} />,
    },
    {
        key: 'images',
        header: 'Images',
        width: '34%',
        hideBelow: 'sm',
        render: (deployment) => <ImagesCell images={deployment.images} />,
    },
    ageColumn<DeploymentInfo>(),
]

// With Namespace added, Images has to go earlier or the name is squeezed to a few characters.
export const deploymentColumnsAllNamespaces = withNamespaceColumn(
    deploymentColumns.map((column): Column<DeploymentInfo> => (column.key === 'images' ? { ...column, hideBelow: 'lg' } : column)),
)
