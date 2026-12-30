import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDeviceAuthorization } from '@/hooks/useAWS'

const TARGET = { sessionName: 'corp', startUrl: 'https://corp.awsapps.com/start', region: 'us-east-1', isNew: true }
const CODE = {
    userCode: 'ABCD-EFGH', verificationUri: 'https://device.example.com/', verificationUriComplete: 'https://device.example.com/?user_code=ABCD-EFGH',
    expiresIn: 600, interval: 1, authorizationId: 'test-authorization',
}

const FAILED = [{ accountId: '000000000001', accountName: 'sandbox', reason: 'AWS could not be reached.', previousRolesKept: false }]

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

/** The request Bridge keeps open while it polls AWS. */
let pending: { signal: AbortSignal; answer: (response: Response) => void } | undefined
let paths: string[]
let completeBody: unknown

beforeEach(() => {
    vi.useFakeTimers()
    pending = undefined
    paths = []
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
        paths.push(url)
        if (url.endsWith('/device/start')) return Promise.resolve(json(200, CODE))
        if (url.endsWith('/device/complete')) {
            completeBody = JSON.parse(init.body as string)
            return new Promise<Response>((resolve, reject) => {
                const signal = init.signal as AbortSignal
                pending = { signal, answer: resolve }
                signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
            })
        }
        return Promise.resolve(json(200, { success: true, message: '', accountsCount: 3, failedAccounts: FAILED }))
    }))
})

afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

async function startWaiting(onBackgroundResult?: () => void) {
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const hook = renderHook(() => useDeviceAuthorization({ onBackgroundResult }), { wrapper })
    await act(async () => {
        void hook.result.current.start(TARGET)
        await vi.advanceTimersByTimeAsync(0)
    })
    expect(hook.result.current.state.status).toBe('waiting')
    return hook
}

const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })

describe('useDeviceAuthorization', () => {
    it('completes the sign-in with its ID alone', async () => {
        const { result } = await startWaiting()
        expect(result.current.state).toMatchObject({ userCode: 'ABCD-EFGH' })
        expect(completeBody).toEqual({ authorizationId: 'test-authorization' })
    })

    it('loads the accounts after the approval', async () => {
        const { result } = await startWaiting()
        pending!.answer(json(200, { success: true, message: '', expiresAt: '2026-12-01T00:00:00Z' }))
        await settle()
        expect(result.current.state).toEqual({ status: 'done', accountsCount: 3, failedAccounts: FAILED })
        expect(vi.getTimerCount()).toBe(0)
    })

    it('stops waiting when cancelled or unmounted, and adds no session', async () => {
        const cancelled = await startWaiting()
        act(() => cancelled.result.current.cancel())
        expect(pending!.signal.aborted).toBe(true)
        expect(cancelled.result.current.state.status).toBe('idle')

        const unmounted = await startWaiting()
        unmounted.unmount()
        await settle()
        expect(pending!.signal.aborted).toBe(true)
        expect(paths.some((path) => path.endsWith('/bridge/sessions'))).toBe(false)
    })

    it('adds no session when the approval arrives as the user cancels', async () => {
        const { result } = await startWaiting()
        pending!.answer(json(200, { success: true, message: '', expiresAt: '2026-12-01T00:00:00Z' }))
        act(() => result.current.cancel())
        await settle()
        expect(result.current.state.status).toBe('idle')
        expect(paths.some((path) => path.endsWith('/bridge/sessions'))).toBe(false)
    })

    it('expires after five minutes even when AWS gave the code ten', async () => {
        const { result } = await startWaiting()
        await act(async () => { await vi.advanceTimersByTimeAsync(300_000) })
        expect(result.current.state.status).toBe('expired')
        expect(pending!.signal.aborted).toBe(true)
    })

    it('explains a refusal and an expiry reported by the backend', async () => {
        const denied = await startWaiting()
        pending!.answer(json(401, { error: 'TOKEN_CREATION_FAILED', message: 'access denied: user rejected authorization or session expired' }))
        await settle()
        expect(denied.result.current.state).toMatchObject({ status: 'error', stage: 'approval', message: 'The sign-in was not approved in the browser.' })

        const expired = await startWaiting()
        pending!.answer(json(401, { error: 'TOKEN_CREATION_FAILED', message: 'device code expired, please start authorization again' }))
        await settle()
        expect(expired.result.current.state.status).toBe('expired')
    })
})
