import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cn } from '@/lib/utils'

/*
 * Tabs switch instantly. They are used many times a session and are driven from the keyboard
 * (arrow keys move between them), so a transition would only delay the content.
 */

const Tabs = React.forwardRef<
    React.ElementRef<typeof TabsPrimitive.Root>,
    React.ComponentPropsWithoutRef<typeof TabsPrimitive.Root>
>(({ className, ...props }, ref) => (
    <TabsPrimitive.Root ref={ref} className={cn('flex min-h-0 flex-col', className)} {...props} />
))
Tabs.displayName = TabsPrimitive.Root.displayName

/** How much of the neighbouring tab stays visible beside the active one, as a sign that there is more. */
const TAB_PEEK = 24

const TabsList = React.forwardRef<
    React.ElementRef<typeof TabsPrimitive.List>,
    React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, forwardedRef) => {
    const ref = React.useRef<HTMLDivElement>(null)
    React.useImperativeHandle(forwardedRef, () => ref.current!)

    // When the tabs do not all fit, keep the active one in view, however it became active.
    React.useEffect(() => {
        const list = ref.current
        if (!list) return
        const reveal = () => {
            const active = list.querySelector('[role="tab"][data-state="active"]')
            if (!active) return
            const { left, right } = active.getBoundingClientRect()
            const frame = list.getBoundingClientRect()
            // Only the list itself is scrolled: `scrollIntoView` would also move a sheet that is still sliding in.
            if (left < frame.left + TAB_PEEK) list.scrollLeft -= frame.left + TAB_PEEK - left
            else if (right > frame.right - TAB_PEEK) list.scrollLeft += right - frame.right + TAB_PEEK
        }
        reveal()
        const observer = new MutationObserver(reveal)
        observer.observe(list, { subtree: true, attributeFilter: ['data-state'] })
        return () => observer.disconnect()
    }, [])

    return (
        <TabsPrimitive.List
            ref={ref}
            className={cn(
                // The rule under the tabs is an inset shadow, so the active tab's underline can sit on top of it
                // without negative margins (those made the row scroll by a pixel when a tab took focus).
                // As tall as its tabs, which are taller on touch screens.
                'flex min-h-9 shrink-0 items-center justify-start overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_hsl(var(--border))] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
                className
            )}
            {...props}
        />
    )
})
TabsList.displayName = TabsPrimitive.List.displayName

const TabsTrigger = React.forwardRef<
    React.ElementRef<typeof TabsPrimitive.Trigger>,
    React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
    <TabsPrimitive.Trigger
        ref={ref}
        className={cn(
            'inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground',
            'hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            'disabled:pointer-events-none disabled:opacity-50',
            'data-[state=active]:border-primary data-[state=active]:text-foreground',
            className
        )}
        {...props}
    />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

const TabsContent = React.forwardRef<
    React.ElementRef<typeof TabsPrimitive.Content>,
    React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
    <TabsPrimitive.Content
        ref={ref}
        // Radix keeps inactive panels in the DOM with the `hidden` attribute, which any display utility
        // (`flex`, `grid`) would override; hide them by state so they never take part in layout.
        className={cn('min-h-0 flex-1 focus-visible:outline-none data-[state=inactive]:hidden', className)}
        {...props}
    />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, TabsTrigger, TabsContent }
