import * as React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Sheet, SheetContent, SheetTitle } from './sheet'
import { Tooltip, TooltipProvider } from './tooltip'

beforeAll(() => {
    // Radix measures the tooltip's trigger with it; jsdom has none.
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    })
    // The positioning code asks every ancestor whether it is in the top layer, which takes jsdom seconds to answer.
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
        return selector === ':modal' || selector === ':popover-open' ? false : matches.call(this, selector)
    })
})
afterEach(cleanup)

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

function Example() {
    const [open, setOpen] = React.useState(true)
    return (
        <TooltipProvider>
            <Sheet open={open} onOpenChange={setOpen}>
                <SheetContent aria-describedby={undefined}>
                    <SheetTitle>sheet</SheetTitle>
                    <Tooltip content="Edit YAML" asChild><button>edit</button></Tooltip>
                </SheetContent>
            </Sheet>
        </TooltipProvider>
    )
}

async function focusAfter(key: string) {
    render(<Example />)
    await settle()
    fireEvent.keyDown(document.activeElement!, { key })
    act(() => screen.getByRole('button', { name: 'edit' }).focus())
}

describe('Tooltip', () => {
    it('opens when the keyboard moves focus to its trigger', async () => {
        await focusAfter('Tab')
        expect(screen.getByRole('tooltip')).toBeTruthy()
    })

    it('stays closed when the app moves focus there', async () => {
        await focusAfter('Enter')
        expect(screen.queryByRole('tooltip')).toBeNull()
    })

    it('does not take the Escape that closes the sheet around it', async () => {
        await focusAfter('Tab')
        await settle()
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await settle()
        expect(screen.queryByRole('tooltip')).toBeNull()
        expect(screen.queryByRole('dialog')).toBeNull()
    })
})
