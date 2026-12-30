import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { cn } from "@/lib/utils"

const Dialog = DialogPrimitive.Root

const DialogTrigger = DialogPrimitive.Trigger

const DialogPortal = DialogPrimitive.Portal

const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Overlay>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay> & { animated?: boolean }
>(({ className, animated = true, ...props }, ref) => (
    <DialogPrimitive.Overlay
        ref={ref}
        className={cn("fixed inset-0 z-50 bg-black/60", animated && "motion-overlay", className)}
        {...props}
    />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

/**
 * Records what had focus when the content mounted. It does so while rendering, because Radix
 * moves focus into the content from an effect.
 */
function RememberFocus({ target }: { target: React.MutableRefObject<Element | null> }) {
    React.useState(() => {
        target.current = document.activeElement
    })
    return null
}

/**
 * Dialogs opened through the `open` prop have no Radix trigger to hand focus back to,
 * so return it to whatever had it before.
 */
function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
    const target = React.useRef<Element | null>(null)
    const handleCloseAutoFocus = (event: Event) => {
        onCloseAutoFocus?.(event)
        const element = target.current
        if (event.defaultPrevented) return
        if (element instanceof HTMLElement && element.isConnected && element !== document.body) {
            element.focus({ preventScroll: true })
            // An opener that is hidden or disabled by now does not take focus: leave that case to Radix.
            if (document.activeElement === element) event.preventDefault()
        }
    }
    return { target, handleCloseAutoFocus }
}

/** Toasts lie above dialogs. Using one is not a click beside the dialog, so it must not close it. */
export function keepOpenForToasts(event: Event) {
    if (event.target instanceof Element && event.target.closest('[data-sonner-toaster]')) event.preventDefault()
}

interface DialogContentProps extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
    /** Hide the built-in close button, for dialogs that render their own. */
    hideClose?: boolean
    /**
     * `false` opens and closes without animation. Use it for keyboard-first surfaces
     * such as the command palette, where motion only adds latency.
     */
    animated?: boolean
}

const DialogContent = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Content>,
    DialogContentProps
>(({ className, children, hideClose = false, animated = true, onCloseAutoFocus, onInteractOutside, ...props }, ref) => {
    const { target, handleCloseAutoFocus } = useReturnFocus(onCloseAutoFocus)

    return (
        <DialogPortal>
            <DialogOverlay animated={animated} />
            <DialogPrimitive.Content
                ref={ref}
                className={cn(
                    // Centred with auto margins, not a transform, so the open/close scale grows from the true centre.
                    "fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg gap-4 overflow-y-auto overscroll-contain rounded-lg border bg-background p-6 shadow-xl outline-none",
                    animated && "motion-dialog",
                    className
                )}
                {...props}
                onCloseAutoFocus={handleCloseAutoFocus}
                onInteractOutside={(event) => {
                    onInteractOutside?.(event)
                    keepOpenForToasts(event)
                }}
            >
                <RememberFocus target={target} />
                {children}
                {hideClose ? null : (
                    <DialogPrimitive.Close
                        className="motion-press absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
                        aria-label="Close"
                    >
                        <X className="h-4 w-4" aria-hidden="true" />
                    </DialogPrimitive.Close>
                )}
            </DialogPrimitive.Content>
        </DialogPortal>
    )
})
DialogContent.displayName = DialogPrimitive.Content.displayName

const DialogHeader = ({
    className,
    ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn("flex min-w-0 flex-col space-y-1.5 pr-8 text-left", className)}
        {...props}
    />
)
DialogHeader.displayName = "DialogHeader"

const DialogFooter = ({
    className,
    ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn(
            "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
            className
        )}
        {...props}
    />
)
DialogFooter.displayName = "DialogFooter"

const DialogTitle = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Title>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Title
        ref={ref}
        className={cn(
            "text-lg font-semibold leading-6 tracking-tight [overflow-wrap:anywhere]",
            className
        )}
        {...props}
    />
))
DialogTitle.displayName = DialogPrimitive.Title.displayName

const DialogDescription = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Description>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Description
        ref={ref}
        className={cn("text-sm text-muted-foreground [overflow-wrap:anywhere]", className)}
        {...props}
    />
))
DialogDescription.displayName = DialogPrimitive.Description.displayName

export {
    Dialog,
    DialogPortal,
    DialogOverlay,
    DialogClose,
    DialogTrigger,
    DialogContent,
    DialogHeader,
    DialogFooter,
    DialogTitle,
    DialogDescription,
}
