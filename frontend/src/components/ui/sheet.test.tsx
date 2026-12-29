import * as React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './sheet'
import { TooltipProvider } from './tooltip'

afterEach(cleanup)

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

function Example({ children }: { children?: React.ReactNode }) {
    const [open, setOpen] = React.useState(true)
    return (
        <TooltipProvider>
            <Sheet open={open} onOpenChange={setOpen}>
                <SheetContent aria-describedby={undefined}>
                    <SheetHeader><SheetTitle>sheet</SheetTitle></SheetHeader>
                    <button>copy</button>
                    {children}
                </SheetContent>
            </Sheet>
        </TooltipProvider>
    )
}

describe('Sheet', () => {
    it('opens with focus on itself, not on its first control', async () => {
        render(<Example />)
        await settle()
        expect(document.activeElement).toBe(screen.getByRole('dialog'))
    })

    it('leaves focus to a child that asks for it', async () => {
        render(<Example><input autoFocus /></Example>)
        await settle()
        expect(document.activeElement).toBe(screen.getByRole('textbox'))
    })

    it('leaves Escape to a terminal, and Shift+Escape leads out of it', async () => {
        const onKeyDown = vi.fn()
        render(<Example><div className="xterm"><textarea onKeyDown={onKeyDown} /></div></Example>)
        await settle()
        const shell = screen.getByRole('textbox')
        act(() => shell.focus())

        fireEvent.keyDown(shell, { key: 'Escape' })
        await settle()
        expect(onKeyDown).toHaveBeenCalledTimes(1)
        expect(document.activeElement).toBe(shell)

        fireEvent.keyDown(shell, { key: 'Escape', shiftKey: true })
        expect(onKeyDown).toHaveBeenCalledTimes(1)
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))

        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await settle()
        expect(screen.queryByRole('dialog')).toBeNull()
    })
})
