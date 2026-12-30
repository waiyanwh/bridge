import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { revealSecret } from '@/api'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SecretDetailSheet } from './SecretDetailSheet'

vi.mock('@/api', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/api')>(),
    revealSecret: vi.fn(),
}))

const SECRET = { name: 'db', namespace: 'default', type: 'Opaque', keys: ['password', 'user'], age: '3d' }
// Made-up placeholders.
const DATA = { password: 'placeholder-one', user: 'placeholder-two' }

beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
})
afterEach(cleanup)

function setup() {
    vi.mocked(revealSecret).mockResolvedValue({ name: 'db', namespace: 'default', data: DATA })
    const client = new QueryClient()
    const view = (open: boolean) => (
        <QueryClientProvider client={client}>
            <TooltipProvider>
                <SecretDetailSheet secret={SECRET} open={open} onOpenChange={() => {}} />
            </TooltipProvider>
        </QueryClientProvider>
    )
    const { rerender } = render(view(true))
    return { client, show: (open: boolean) => rerender(view(open)) }
}

describe('SecretDetailSheet', () => {
    it('asks for nothing until a key is revealed, then shows that key only', async () => {
        const { client } = setup()
        expect(revealSecret).not.toHaveBeenCalled()

        fireEvent.click(screen.getByRole('button', { name: 'Reveal value of password' }))
        expect(await screen.findByText(DATA.password)).toBeTruthy()
        expect(screen.queryByText(DATA.user)).toBeNull()

        // Neither cache may hold on to the answer, which contains every key.
        await waitFor(() => expect(client.getMutationCache().getAll()).toHaveLength(0))
        expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data ?? null))).not.toContain('placeholder')
    })

    it('hides values again on request, and when it is closed and reopened', async () => {
        const { show } = setup()
        fireEvent.click(screen.getByRole('button', { name: 'Reveal value of password' }))
        await screen.findByText(DATA.password)
        fireEvent.click(screen.getByRole('button', { name: 'Hide value of password' }))
        expect(screen.queryByText(DATA.password)).toBeNull()

        fireEvent.click(screen.getByRole('button', { name: 'Reveal value of password' }))
        await screen.findByText(DATA.password)
        show(false)
        show(true)
        expect(screen.queryByText(DATA.password)).toBeNull()
    })

    it('describes a binary value and offers it as base64 instead of showing it', async () => {
        setup()
        vi.mocked(revealSecret).mockResolvedValue({
            name: 'db', namespace: 'default', data: { ...DATA, user: '/wD+' }, binary: { user: { encoding: 'base64', size: 3 } },
        })
        fireEvent.click(screen.getByRole('button', { name: 'Reveal value of user' }))
        expect(await screen.findByText('Binary value, 3 bytes.')).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Copy user as base64' })).toBeTruthy()
        expect(screen.queryByText('/wD+')).toBeNull()
    })

    it('explains a refused reveal beside the key', async () => {
        setup()
        vi.mocked(revealSecret).mockRejectedValue(new Error('secrets "db" is forbidden'))
        fireEvent.click(screen.getByRole('button', { name: 'Reveal value of user' }))
        expect((await screen.findByRole('alert')).textContent).toContain('is forbidden')
    })
})
