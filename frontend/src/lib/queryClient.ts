import { QueryClient } from '@tanstack/react-query'
import { isApiError } from '@/api'

/** A 4xx answer will not change on its own; anything else gets one more attempt. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
    if (isApiError(error) && error.isClientError) return false
    return failureCount < 1
}

export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            // Bridge talks to a server on this machine, so it must keep working without internet access.
            networkMode: 'always',
            staleTime: 5_000,
            refetchOnMount: true,
            refetchOnWindowFocus: true,
            refetchOnReconnect: true,
            retry: shouldRetry,
        },
        mutations: {
            networkMode: 'always',
            retry: false,
        },
    },
})
