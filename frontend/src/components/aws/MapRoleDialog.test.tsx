import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ClusterProvider, clusterKey } from '@/context/ClusterContext'
import { MapRoleDialog } from './MapRoleDialog'

const CHOICE = {
    session: { name: 'corp', startUrl: 'https://corp.example.com/start', region: 'us-east-1', isLoggedIn: true },
    account: { accountId: '000000000000', accountName: 'staging', roles: ['Admin'] },
    roleName: 'Admin',
}
const CONTEXTS = {
    contexts: [{ name: 'staging', cluster: 'staging', user: 'u', namespace: '', isCurrent: true }],
    currentContext: 'staging', currentCluster: 'staging', currentServer: 'https://cluster.invalid', count: 1,
}
const PODS_KEY = clusterKey('staging', 'pods')

let answers: Record<string, { status?: number; body: unknown }>
let posts: { url: string; body: unknown }[]

beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})
beforeEach(() => {
    posts = []
    answers = { '/contexts': { body: CONTEXTS }, '/aws/sso/bridge/context-mappings': { body: { mappings: null, count: 0 } } }
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
        const path = url.replace('/api/v1', '')
        if (init.method === 'POST') posts.push({ url: path, body: JSON.parse(String(init.body)) })
        const { status = 200, body } = answers[path]
        return Promise.resolve(new Response(JSON.stringify(body), { status }))
    }))
})
afterEach(() => {
    act(() => void toast.dismiss())
    cleanup()
})

/** Maps the role to the connected cluster and returns the cache entry of a page of that cluster. */
async function mapRole(answer: { status?: number; body: unknown }) {
    answers['/aws/sso/bridge/context-mapping'] = answer
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(PODS_KEY, [])
    const onOpenChange = vi.fn()
    render(
        <QueryClientProvider client={client}>
            <ClusterProvider>
                <MapRoleDialog open onOpenChange={onOpenChange} choice={CHOICE} />
            </ClusterProvider>
            <Toaster />
        </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('radio'))
    expect(screen.getByText(/reconnects with the role right away/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Map role' }))
    return { onOpenChange, isStale: () => client.getQueryState(PODS_KEY)?.isInvalidated }
}

describe('MapRoleDialog', () => {
    it('loads the cluster data again after a reconnect', async () => {
        const { onOpenChange, isStale } = await mapRole({ body: { success: true, message: '', connection: 'reconnected' } })
        expect(await screen.findByText('Bridge now uses Admin for staging.')).toBeTruthy()
        expect(onOpenChange).toHaveBeenCalledWith(false)
        expect(isStale()).toBe(true)
    })

    it('leaves the cluster data alone when another cluster is active', async () => {
        const { onOpenChange, isStale } = await mapRole({ body: { success: true, message: '', connection: 'unchanged' } })
        expect(await screen.findByText('Bridge uses Admin for staging when you switch to it.')).toBeTruthy()
        expect(onOpenChange).toHaveBeenCalledWith(false)
        expect(isStale()).toBe(false)
    })

    it('says why the reconnect failed and tries again on request', async () => {
        const { onOpenChange, isStale } = await mapRole({ body: { success: true, message: '', connection: 'failed', reconnectError: 'first reason' } })
        expect(await screen.findByText(/first reason/)).toBeTruthy()
        expect(onOpenChange).toHaveBeenCalledWith(false) // the mapping itself was saved
        expect(isStale()).toBe(false)

        answers['/contexts/reload'] = { status: 400, body: { error: 'RECONNECT_FAILED', message: 'second reason' } }
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        expect(await screen.findByText(/second reason/)).toBeTruthy()

        answers['/contexts/reload'] = { body: { connection: 'reconnected' } }
        await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1))
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        expect(await screen.findByText('Bridge now uses Admin for staging.')).toBeTruthy()
        expect(isStale()).toBe(true)
        // The mapping is not sent again: that would edit the kubeconfig once more.
        expect(posts.map((post) => post.url)).toEqual(['/aws/sso/bridge/context-mapping', '/contexts/reload', '/contexts/reload'])
        expect(posts[1].body).toEqual({ contextName: 'staging' })
    })

    it('reports both problems when the kubeconfig could not be edited either', async () => {
        const { onOpenChange } = await mapRole({
            status: 500,
            body: { error: 'KUBECONFIG_UPDATE_FAILED', message: 'no exec config', connection: 'failed', reconnectError: 'token expired' },
        })
        expect(await screen.findByText(/your kubeconfig was not changed: no exec config/)).toBeTruthy()
        expect(await screen.findByText(/token expired/)).toBeTruthy()
        expect(onOpenChange).not.toHaveBeenCalled()
    })
})
