import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { request, type ContextsResponse } from '@/api'
import { ClusterProvider } from '@/context/ClusterContext'
import { ProtectionProvider } from '@/context/ProtectionContext'
import { GuardedButton } from './GuardedButton'
import { ProtectionControl } from './ProtectionControl'

const NAME = 'arn:aws:eks:eu-west-1:000000000000:cluster/shop-prod'

let contexts: ContextsResponse
let posts: { path: string; body: unknown }[]
let unlockAnswer: { status: number; body: unknown } | undefined
const run = vi.fn()

beforeEach(() => {
    run.mockClear()
    posts = []
    unlockAnswer = undefined
    contexts = {
        contexts: [{ name: NAME, cluster: NAME, user: 'u', namespace: '', isCurrent: true, protected: true, protectedBy: 'default' }],
        currentContext: NAME, currentCluster: NAME, currentServer: 'https://cluster.invalid', count: 1,
    }
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
        const path = url.replace('/api/v1', '')
        const reply = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
        if (path === '/contexts') return reply(contexts)
        posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined })
        if (path === '/change') return reply({ error: 'CONTEXT_PROTECTED', message: 'refused', contextName: NAME }, 403)
        if (unlockAnswer) return reply(unlockAnswer.body, unlockAnswer.status)
        const info = path === '/contexts/unlock'
            ? { protected: true, protectedBy: 'default' as const, unlockedUntil: new Date(Date.now() + 15 * 60_000).toISOString() }
            : { protected: true, protectedBy: 'default' as const }
        contexts = { ...contexts, contexts: [{ ...contexts.contexts[0], unlockedUntil: undefined, ...info }] }
        return reply({ contextName: NAME, ...info })
    }))
})
afterEach(() => {
    vi.useRealTimers()
    act(() => void toast.dismiss())
    cleanup()
    vi.unstubAllGlobals()
})

async function renderApp() {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ClusterProvider>
                <ProtectionProvider>
                    <ProtectionControl />
                    <GuardedButton onClick={run}>Restart</GuardedButton>
                </ProtectionProvider>
            </ClusterProvider>
            <Toaster />
        </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Unlock…' })
}

async function openFromAction() {
    const button = screen.getByRole('button', { name: 'Restart (protected)' })
    button.focus()
    fireEvent.click(button)
    return screen.findByRole('dialog', { name: 'Unlock shop-prod?' })
}

const confirmButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Unlock for/ })

describe('UnlockDialog', () => {
    it('opens instead of running the action, and names the whole context', async () => {
        await renderApp()
        const dialog = await openFromAction()
        expect(run).not.toHaveBeenCalled()
        expect(dialog.textContent).toContain(NAME)
        expect(document.activeElement).toBe(screen.getByLabelText('Type shop-prod to confirm'))
    })

    it('unlocks for 15 minutes once the name is typed, and does not continue the action', async () => {
        await renderApp()
        await openFromAction()
        expect(confirmButton().disabled).toBe(true)
        fireEvent.submit(confirmButton().closest('form')!)
        expect(posts).toEqual([])

        expect(screen.getByRole<HTMLInputElement>('radio', { name: '15' }).checked).toBe(true)
        fireEvent.change(screen.getByLabelText('Type shop-prod to confirm'), { target: { value: 'shop-prod' } })
        fireEvent.click(confirmButton())

        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(posts).toEqual([{ path: '/contexts/unlock', body: { contextName: NAME, minutes: 15 } }])
        expect(run).not.toHaveBeenCalled()
        expect(screen.getByText('15')).toBeTruthy()

        // The user presses the button again, and this time it acts.
        fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
        expect(run).toHaveBeenCalledTimes(1)

        fireEvent.click(screen.getByRole('button', { name: 'Lock now' }))
        expect(await screen.findByRole('button', { name: 'Restart (protected)' })).toBeTruthy()
        expect(posts[1]).toEqual({ path: '/contexts/lock', body: { contextName: NAME } })
    })

    it('sends the chosen time', async () => {
        await renderApp()
        await openFromAction()
        fireEvent.click(screen.getByRole('radio', { name: '60' }))
        fireEvent.change(screen.getByLabelText('Type shop-prod to confirm'), { target: { value: NAME } })
        fireEvent.click(screen.getByRole('button', { name: 'Unlock for 60 minutes' }))
        await waitFor(() => expect(posts).toEqual([{ path: '/contexts/unlock', body: { contextName: NAME, minutes: 60 } }]))
    })

    it('stays open and says why when unlocking fails', async () => {
        unlockAnswer = { status: 404, body: { error: 'CONTEXT_NOT_FOUND', message: 'The kubeconfig has no such context.' } }
        await renderApp()
        await openFromAction()
        fireEvent.change(screen.getByLabelText('Type shop-prod to confirm'), { target: { value: 'shop-prod' } })
        fireEvent.click(confirmButton())
        expect(await screen.findByText('The kubeconfig has no such context.')).toBeTruthy()
        expect(screen.getByRole('dialog')).toBeTruthy()
    })

    it('closes on Escape, forgets what was typed and gives the focus back', async () => {
        await renderApp()
        await openFromAction()
        fireEvent.change(screen.getByLabelText('Type shop-prod to confirm'), { target: { value: 'shop-prod' } })
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Restart (protected)' })))
        await openFromAction()
        expect(screen.getByLabelText<HTMLInputElement>('Type shop-prod to confirm').value).toBe('')
    })
})

describe('protection of the connected cluster', () => {
    it('is back when the time runs out, without a reload', async () => {
        contexts.contexts[0].unlockedUntil = new Date(Date.now() + 400).toISOString()
        render(
            <QueryClientProvider client={new QueryClient()}>
                <ClusterProvider>
                    <ProtectionProvider><GuardedButton onClick={run}>Restart</GuardedButton></ProtectionProvider>
                </ClusterProvider>
            </QueryClientProvider>,
        )
        // Not locked at first, and no request is needed for the lock to return.
        expect(await screen.findByRole('button', { name: 'Restart' })).toBeTruthy()
        const calls = vi.mocked(fetch).mock.calls.length
        expect(await screen.findByRole('button', { name: 'Restart (protected)' }, { timeout: 2000 })).toBeTruthy()
        expect(vi.mocked(fetch).mock.calls.length).toBe(calls)
    })

    it('answers refused requests with one toast that opens the dialog', async () => {
        await renderApp()
        await act(async () => {
            await Promise.allSettled([request('/change', { method: 'POST' }), request('/change', { method: 'POST' })])
        })
        expect(await screen.findAllByText('shop-prod is protected')).toHaveLength(1)
        fireEvent.click(screen.getByRole('button', { name: 'Unlock' }))
        expect(await screen.findByRole('dialog', { name: 'Unlock shop-prod?' })).toBeTruthy()
    })
})
