import * as React from 'react'
import { flushSync } from 'react-dom'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '@/lib/utils'

/** Keys that move focus. Any other key that ends in a focus change (Escape, Enter) did so through the app. */
const FOCUS_KEYS = ['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']

/** Whether the last thing the user did was move focus with the keyboard. */
let isMovingFocus = false

function trackFocusKeys() {
    const onKeyDown = (event: KeyboardEvent) => {
        isMovingFocus = FOCUS_KEYS.includes(event.key)
    }
    const onPointerDown = () => {
        isMovingFocus = false
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
        window.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('pointerdown', onPointerDown, true)
    }
}

/**
 * One provider for the app. The first tooltip waits before showing; moving on to a neighbouring
 * control within `skipDelayDuration` shows the next one immediately and without animation.
 */
export function TooltipProvider({ children }: { children: React.ReactNode }) {
    React.useEffect(trackFocusKeys, [])
    return (
        <TooltipPrimitive.Provider delayDuration={400} skipDelayDuration={300}>
            {children}
        </TooltipPrimitive.Provider>
    )
}

interface TooltipProps {
    /** Tooltip text. When empty, the children render without a tooltip. */
    content: React.ReactNode
    children: React.ReactNode
    className?: string
    side?: 'top' | 'bottom' | 'left' | 'right'
    align?: 'start' | 'center' | 'end'
    /**
     * Attach to the child element itself instead of a wrapper. Use for buttons and links, so the
     * tooltip also appears on keyboard focus. The child must forward its ref.
     */
    asChild?: boolean
}

export function Tooltip({ content, children, className, side = 'top', align = 'center', asChild = false }: TooltipProps) {
    const [open, setOpen] = React.useState(false)

    React.useEffect(() => {
        if (!open) return
        // Radix counts an open tooltip as the top layer, so Escape would close only the tooltip and leave
        // the dialog around it open. Take the tooltip away before Radix sees the key, then have the
        // layers work out again, right now, which of them is on top (Radix's own signal would come too late).
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing) return
            flushSync(() => setOpen(false))
            flushSync(() => document.dispatchEvent(new CustomEvent('dismissableLayer.update')))
        }
        window.addEventListener('keydown', onKeyDown, true)
        return () => window.removeEventListener('keydown', onKeyDown, true)
    }, [open])

    if (content === null || content === undefined || content === '' || content === false) {
        return <>{children}</>
    }

    return (
        <TooltipPrimitive.Root open={open} onOpenChange={setOpen}>
            <TooltipPrimitive.Trigger
                asChild
                onFocus={(event) => {
                    // Focus that a closing dialog hands back is not a request for the tooltip. This keeps Radix from opening it.
                    if (!isMovingFocus) event.preventDefault()
                }}
            >
                {asChild ? children : <span className="inline-flex max-w-full">{children}</span>}
            </TooltipPrimitive.Trigger>
            <TooltipPrimitive.Portal>
                <TooltipPrimitive.Content
                    side={side}
                    align={align}
                    sideOffset={6}
                    collisionPadding={8}
                    className={cn(
                        'motion-tooltip z-[60] max-w-xs origin-[--radix-tooltip-content-transform-origin] rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md [overflow-wrap:anywhere]',
                        className
                    )}
                >
                    {content}
                </TooltipPrimitive.Content>
            </TooltipPrimitive.Portal>
        </TooltipPrimitive.Root>
    )
}
