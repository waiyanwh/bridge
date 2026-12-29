import { CRDGroupList, CRDGroupListSkeleton } from '@/components/crd'
import { QueryBoundary } from '@/components/resource'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { StaleNotice } from '@/components/ui/state'
import { useCRDGroups } from '@/hooks'

export function CRDExplorerPage() {
    const query = useCRDGroups()

    return (
        <>
            <PageHeader
                title="Custom Resources"
                description="Kinds that operators and other extensions add to this cluster, by API group."
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            {query.isError && query.data !== undefined ? (
                <StaleNotice className="mb-3" error={query.error} onRetry={() => { void query.refetch() }} isRetrying={query.isFetching}>
                    Showing the last data Bridge received.
                </StaleNotice>
            ) : null}

            <QueryBoundary query={query} what="custom resources" skeleton={<CRDGroupListSkeleton />}>
                {(groups) => <CRDGroupList groups={groups ?? []} />}
            </QueryBoundary>
        </>
    )
}
