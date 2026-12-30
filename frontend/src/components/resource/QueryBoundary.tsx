import type { ReactNode } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/ui/state'

interface QueryLike<T> {
    data: T | undefined
    isPending: boolean
    isError: boolean
    error: Error | null
    isFetching: boolean
    refetch: () => unknown
}

interface QueryBoundaryProps<T> {
    query: QueryLike<T>
    /** What is being loaded, for the error title: "pod details". */
    what: string
    /** Placeholder while loading. Defaults to a few lines of skeleton text. */
    skeleton?: ReactNode
    children: (data: T) => ReactNode
}

/**
 * Loading and error handling for content that is not a table: detail panels, tabs, cards.
 * Shows a skeleton, then either the content or a retryable error. Data already on screen stays
 * there if a later refresh fails.
 */
export function QueryBoundary<T>({ query, what, skeleton, children }: QueryBoundaryProps<T>) {
    if (query.data !== undefined) return <>{children(query.data)}</>

    if (query.isError) {
        return (
            <ErrorState
                size="sm"
                title={`Couldn't load ${what}`}
                error={query.error}
                onRetry={() => { void query.refetch() }}
                isRetrying={query.isFetching}
            />
        )
    }

    return (
        <>
            {skeleton ?? (
                <div className="space-y-3" aria-busy="true" aria-label={`Loading ${what}`}>
                    <Skeleton className="h-4 w-1/3" />
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-24 w-full" />
                </div>
            )}
        </>
    )
}
