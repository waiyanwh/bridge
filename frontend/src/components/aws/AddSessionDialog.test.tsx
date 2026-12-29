import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AddSessionDialog } from './AddSessionDialog'

const CODE = {
    userCode: 'ABCD-EFGH', verificationUri: 'https://device.example.com/', verificationUriComplete: 'https://device.example.com/?user_code=ABCD-EFGH',
    expiresIn: 600, interval: 1, authorizationId: 'test-authorization',
}

/** The request Bridge keeps open until the sign-in is approved. */
let waiting: AbortSignal | undefined
let paths: string[]

beforeEach(() => {
    waiting = undefined
    paths = []
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
        paths.push(url)
        if (url.endsWith('/device/start')) return Promise.resolve(new Response(JSON.stringify(CODE)))
        waiting = init.signal as AbortSignal
        return new Promise<Response>((_, reject) => waiting?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
    }))
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

describe('AddSessionDialog', () => {
    it('cancels the sign-in on Escape, without waiting for the dialog to leave the page', async () => {
        const onOpenChange = vi.fn()
        render(
            <QueryClientProvider client={new QueryClient()}>
                <AddSessionDialog open onOpenChange={onOpenChange} sessions={[]} sessionsKnown />
            </QueryClientProvider>,
        )
        fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'corp' } })
        fireEvent.change(screen.getByLabelText('Start URL'), { target: { value: 'https://corp.awsapps.com/start' } })
        fireEvent.change(screen.getByLabelText('Identity Center region'), { target: { value: 'us-east-1' } })
        fireEvent.submit(screen.getByLabelText('Session name').closest('form')!)
        await screen.findByText('ABCD-EFGH')
        expect(waiting?.aborted).toBe(false)

        // `open` stays true here, as it does in effect while the dialog fades out.
        await act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }))
        expect(onOpenChange).toHaveBeenCalledWith(false)
        expect(waiting?.aborted).toBe(true)
        expect(paths).toHaveLength(2)
    })
})
