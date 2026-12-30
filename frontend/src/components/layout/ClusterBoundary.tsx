import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ServerOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/ui/state'
import { useCluster } from '@/context/ClusterContext'

/** Placeholder with the proportions of a list page, shown while a page or its cluster is loading. */
export function PageSkeleton() {
    return (
        <div aria-busy="true" aria-label="Loading">
            <div className="mb-5 space-y-2">
                <Skeleton className="h-7 w-44" />
                <Skeleton className="h-4 w-72 max-w-full" />
            </div>
            <div className="space-y-3">
                <div className="flex min-h-9 items-center justify-between">
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="hidden h-9 w-64 sm:block" />
                </div>
                <Skeleton className="h-[26rem] w-full rounded-lg" />
            </div>
        </div>
    )
}

/**
 * Wraps every page that shows cluster data. Pages inside it can assume Bridge answered and a
 * Kubernetes context is selected; the three other situations are explained here, once.
 */
export function ClusterBoundary({ children }: { children: ReactNode }) {
    const { context, isLoading, error, isRetrying, refetch } = useCluster()

    if (isLoading) return <PageSkeleton />

    if (error) {
        return (
            <ErrorState
                title="Bridge isn't responding"
                error={error}
                onRetry={refetch}
                isRetrying={isRetrying}
            />
        )
    }

    if (!context) {
        return (
            <EmptyState
                icon={ServerOff}
                title="No cluster selected"
                description="Your kubeconfig has no current context. Choose a cluster from the switcher in the sidebar, or sign in to AWS to add your EKS clusters."
                action={
                    <Button asChild variant="outline" size="sm">
                        <Link to="/cloud-accounts">Open AWS SSO</Link>
                    </Button>
                }
            />
        )
    }

    return <>{children}</>
}
