import * as React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dialog, DialogContent, DialogTitle } from './dialog'
import { Sheet, SheetContent, SheetTitle } from './sheet'

afterEach(cleanup)

const kinds = [
    { kind: 'dialog', Root: Dialog, Content: DialogContent, Title: DialogTitle },
    { kind: 'sheet', Root: Sheet, Content: SheetContent, Title: SheetTitle },
]

// Radix moves focus from effects and, on close, from a timeout.
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

async function openFrom(name: string) {
    const opener = screen.getByRole('button', { name })
    opener.focus()
    fireEvent.click(opener)
    await settle()
    expect(document.activeElement).not.toBe(opener)
    return opener
}

async function pressEscape() {
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await settle()
}

describe.each(kinds)('controlled $kind', ({ Root, Content, Title }) => {
    function Example({ onCloseAutoFocus }: { onCloseAutoFocus?: (event: Event) => void }) {
        const [open, setOpen] = React.useState(false)
        return (
            <>
                <button onClick={() => setOpen(true)}>open</button>
                <Root open={open} onOpenChange={setOpen}>
                    <Content aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
                        <Title>title</Title>
                        <input autoFocus aria-label="field" />
                    </Content>
                </Root>
            </>
        )
    }

    it.each([false, true])('returns focus to the opener (strict mode: %s)', async (reactStrictMode) => {
        render(<Example />, { reactStrictMode })
        const opener = await openFrom('open')
        expect(document.activeElement).toBe(screen.getByRole('textbox'))
        await pressEscape()
        await waitFor(() => expect(document.activeElement).toBe(opener))
    })

    it('leaves focus to a caller that prevents the default', async () => {
        const onCloseAutoFocus = vi.fn((event: Event) => event.preventDefault())
        render(<Example onCloseAutoFocus={onCloseAutoFocus} />)
        const opener = await openFrom('open')
        await pressEscape()
        expect(onCloseAutoFocus).toHaveBeenCalled()
        expect(document.activeElement).not.toBe(opener)
    })
})

describe.each(kinds)('$kind over a sheet', ({ Root, Content, Title }) => {
    function Nested() {
        const [outer, setOuter] = React.useState(false)
        const [inner, setInner] = React.useState(false)
        return (
            <>
                <button onClick={() => setOuter(true)}>outer</button>
                <Sheet open={outer} onOpenChange={setOuter}>
                    <SheetContent aria-describedby={undefined}>
                        <SheetTitle>sheet</SheetTitle>
                        <button onClick={() => setInner(true)}>inner</button>
                        <Root open={inner} onOpenChange={setInner}>
                            <Content aria-describedby={undefined}>
                                <Title>nested</Title>
                                <button>ok</button>
                            </Content>
                        </Root>
                    </SheetContent>
                </Sheet>
            </>
        )
    }

    it('returns focus one level at a time', async () => {
        render(<Nested />)
        const outer = await openFrom('outer')
        const inner = await openFrom('inner')
        await pressEscape()
        expect(document.activeElement).toBe(inner)
        await pressEscape()
        expect(document.activeElement).toBe(outer)
    })
})
