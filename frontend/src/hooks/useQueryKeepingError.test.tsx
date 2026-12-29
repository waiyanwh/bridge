import type { ReactNode } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'
import { useQueryKeepingError, type KeptQueryResult } from './useQueryKeepingError'

afterEach(cleanup)

/** The result is a proxy that answers by name, so the fields are read one by one. */
const flags = ({ isPending, isError, isRetrying }: KeptQueryResult<string>) => ({ isPending, isError, isRetrying })

/** A query whose attempts are answered by hand. */
function setup() {
    const attempts: { resolve: (value: string) => void; reject: (error: Error) => void }[] = []
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const mount = () => renderHook(() => useQueryKeepingError<string>({
        queryKey: ['pods'],
        queryFn: () => new Promise<string>((resolve, reject) => attempts.push({ resolve, reject })),
    }), { wrapper })
    return { attempts, client, mount }
}

describe('useQueryKeepingError', () => {
    it('keeps the error while a query without data is asked again, until it succeeds', async () => {
        const { attempts, mount } = setup()
        const { result } = mount()
        expect(flags(result.current)).toEqual({ isPending: true, isError: false, isRetrying: false })

        const failure = new Error('timeout')
        act(() => attempts[0].reject(failure))
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(result.current.isRetrying).toBe(false)

        act(() => void result.current.refetch())
        await waitFor(() => expect(result.current.isFetching).toBe(true))
        expect(flags(result.current)).toEqual({ isPending: false, isError: true, isRetrying: true })
        expect(result.current.status).toBe('error')
        expect(result.current.error).toBe(failure)

        act(() => attempts[1].resolve('ok'))
        await waitFor(() => expect(result.current.data).toBe('ok'))
        expect(flags(result.current)).toEqual({ isPending: false, isError: false, isRetrying: false })
    })

    it('shows the error to a component that mounts during the retry', async () => {
        const { attempts, mount } = setup()
        const first = mount()
        act(() => attempts[0].reject(new Error('timeout')))
        await waitFor(() => expect(first.result.current.isError).toBe(true))
        act(() => void first.result.current.refetch())
        await waitFor(() => expect(first.result.current.isFetching).toBe(true))
        expect(flags(mount().result.current)).toEqual({ isPending: false, isError: true, isRetrying: true })
    })

    it('starts over after a reset', async () => {
        const { attempts, client, mount } = setup()
        const { result } = mount()
        act(() => attempts[0].reject(new Error('timeout')))
        await waitFor(() => expect(result.current.isError).toBe(true))
        act(() => void client.resetQueries({ queryKey: ['pods'] }))
        await waitFor(() => expect(result.current.isFetching).toBe(true))
        expect(flags(result.current)).toEqual({ isPending: true, isError: false, isRetrying: false })
    })
})
