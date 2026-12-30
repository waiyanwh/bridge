import { FolderTree } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import { Breadcrumbs, NamespaceQuotas, NamespaceResources } from '@/components/namespaces'
import { Button } from '@/components/ui/button'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/state'
import { useClusterInvalidate, useNamespaces } from '@/hooks'

const CRUMBS = [{ label: 'Namespaces', to: '/namespaces' }]

/** Query keys of everything this page shows about a namespace. */
const NAMESPACE_DATA = ['resourcequotas', 'pods', 'deployments', 'services', 'events']

/**
 * Overview of one namespace. The namespace in the URL is the scope: the page neither reads nor
 * changes the namespace picker's selection.
 */
export function NamespaceDetailPage() {
    const { namespace = '' } = useParams<{ namespace: string }>()
    const namespaces = useNamespaces()
    const invalidate = useClusterInvalidate()

    // Lists of a namespace that does not exist come back empty rather than failing, so existence
    // is checked against the cluster's namespaces. Someone who may not list namespaces at all
    // still gets the page: for them there is nothing to check against.
    const known = namespaces.data?.namespaces
    const isChecking = known === undefined && namespaces.isPending
    const notFound = known !== undefined && known.length > 0 && !known.includes(namespace)

    const refresh = () => Promise.all([
        namespaces.refetch(),
        ...NAMESPACE_DATA.map((key) => invalidate(key, namespace)),
    ])

    return (
        <>
            <Breadcrumbs items={CRUMBS} />
            <PageHeader
                title={namespace}
                description={notFound ? undefined : 'Resource quotas, workloads and recent events of this namespace.'}
                actions={notFound ? undefined : <RefreshButton onRefresh={refresh} />}
            />

            {isChecking ? (
                <div aria-busy="true" aria-label="Loading namespace" className="space-y-6">
                    <Skeleton className="h-[6.5rem] w-full rounded-lg" />
                    <Skeleton className="h-[26rem] w-full rounded-lg" />
                </div>
            ) : notFound ? (
                <div className="rounded-lg border bg-surface">
                    <EmptyState
                        icon={FolderTree}
                        title="Namespace not found"
                        description={
                            <>
                                This cluster has no namespace named <span className="font-mono text-foreground">{namespace}</span>. It may have been deleted, or the link may be mistyped.
                            </>
                        }
                        action={
                            <Button asChild variant="outline" size="sm">
                                <Link to="/namespaces">Show all namespaces</Link>
                            </Button>
                        }
                    />
                </div>
            ) : (
                // Keyed by the namespace, so tabs and open details never carry over from another one.
                <div key={namespace}>
                    <NamespaceQuotas namespace={namespace} />
                    <NamespaceResources namespace={namespace} />
                </div>
            )}
        </>
    )
}
