import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { FileCode, Maximize2, Minimize2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { keepOpenForToasts } from "@/components/ui/dialog"
import { Tooltip } from "@/components/ui/tooltip"

import { cn } from "@/lib/utils"

// The editor is heavy and rarely opened; load it only when someone asks for it.
const YamlEditorDialog = React.lazy(() =>
    import("@/components/YamlEditorDialog").then((module) => ({ default: module.YamlEditorDialog }))
)

const Sheet = DialogPrimitive.Root

const SheetTrigger = DialogPrimitive.Trigger

const SheetClose = DialogPrimitive.Close

const SheetPortal = DialogPrimitive.Portal

const SheetOverlay = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Overlay>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Overlay
        className={cn(
            // Fades over the same time the sheet takes to slide.
            "motion-overlay fixed inset-0 z-50 bg-black/50 [--motion-in:var(--sheet-in)] [--motion-out:var(--sheet-out)]",
            className
        )}
        {...props}
        ref={ref}
    />
))
SheetOverlay.displayName = DialogPrimitive.Overlay.displayName

interface SheetContentProps
    extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
    side?: "top" | "bottom" | "left" | "right"
}

const sheetSides = {
    top: "inset-x-0 top-0 max-h-[85dvh] border-b",
    bottom: "inset-x-0 bottom-0 max-h-[85dvh] border-t",
    left: "inset-y-0 left-0 h-full w-full border-r md:w-3/5 md:max-w-4xl",
    right: "inset-y-0 right-0 h-full w-full border-l md:w-3/5 md:max-w-4xl",
}

interface SheetContextType {
    isMaximized: boolean
    toggleMaximize: () => void
}
const SheetContext = React.createContext<SheetContextType>({
    isMaximized: false,
    toggleMaximize: () => { },
})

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
        } else if (element && !element.isConnected && !document.querySelector('[role="dialog"][data-state="open"]')) {
            // The row it was opened from is gone (deleted, revoked): start over at the page instead of at the top of the document.
            event.preventDefault()
            document.getElementById('main')?.focus({ preventScroll: true })
        }
    }
    return { target, handleCloseAutoFocus }
}

/**
 * Escape belongs to the shell while a terminal has focus (vim, less), and so does Tab. Shift+Escape
 * is the keyboard way out: it moves focus to the sheet's close button, where both keys work again.
 */
function handleTerminalEscape(event: KeyboardEvent) {
    const terminal = event.target instanceof Element ? event.target.closest('.xterm') : null
    if (!terminal) return
    // Keeps Radix from closing the sheet; the terminal still receives the key.
    event.preventDefault()
    if (!event.shiftKey) return
    event.stopPropagation()
    terminal.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-sheet-close]')?.focus()
}

const SheetContent = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Content>,
    SheetContentProps
>(({ side = "right", className, children, onOpenAutoFocus, onCloseAutoFocus, onEscapeKeyDown, onInteractOutside, ...props }, ref) => {
    const { target, handleCloseAutoFocus } = useReturnFocus(onCloseAutoFocus)
    const [isMaximized, setIsMaximized] = React.useState(false)
    const context = React.useMemo(
        () => ({ isMaximized, toggleMaximize: () => setIsMaximized((value) => !value) }),
        [isMaximized]
    )

    return (
        <SheetPortal>
            <SheetOverlay />
            <SheetContext.Provider value={context}>
                <DialogPrimitive.Content
                    ref={ref}
                    data-side={side}
                    className={cn(
                        "motion-sheet fixed z-50 overflow-y-auto overscroll-contain bg-background p-6 shadow-xl outline-none",
                        sheetSides[side],
                        // Width changes instantly: animating it would re-lay-out the whole sheet every frame.
                        isMaximized && "md:!w-[95%] md:!max-w-none",
                        className
                    )}
                    {...props}
                    onOpenAutoFocus={(event) => {
                        onOpenAutoFocus?.(event)
                        if (event.defaultPrevented) return
                        // The sheet itself, not its first control (a copy button): Enter must not act on
                        // something nobody chose. A child with `autoFocus` has focus already and never gets here.
                        event.preventDefault()
                        if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
                    }}
                    onCloseAutoFocus={handleCloseAutoFocus}
                    onInteractOutside={(event) => {
                        onInteractOutside?.(event)
                        keepOpenForToasts(event)
                    }}
                    onEscapeKeyDown={(event) => {
                        onEscapeKeyDown?.(event)
                        handleTerminalEscape(event)
                    }}
                >
                    <RememberFocus target={target} />
                    {children}
                </DialogPrimitive.Content>
            </SheetContext.Provider>
        </SheetPortal>
    )
})
SheetContent.displayName = DialogPrimitive.Content.displayName

interface SheetHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
    /** With `resourceName` and `namespace` (`''` for cluster-scoped kinds), adds an Edit YAML action for that resource. */
    resourceKind?: string
    resourceName?: string
    namespace?: string
    group?: string
    version?: string
    onYamlSuccess?: () => void
}

const SheetHeader = ({
    className,
    children,
    resourceKind,
    resourceName,
    namespace,
    group,
    version,
    onYamlSuccess,
    ...props
}: SheetHeaderProps) => {
    const { isMaximized, toggleMaximize } = React.useContext(SheetContext)
    const [yamlEditorOpen, setYamlEditorOpen] = React.useState(false)
    // `namespace` is an empty string for cluster-scoped kinds; only its absence turns the action off.
    const canEditYaml = Boolean(resourceKind && resourceName) && namespace !== undefined

    return (
        <div className={cn("relative mb-4 flex items-start justify-between gap-4", className)} {...props}>
            <div className="flex min-w-0 flex-1 flex-col space-y-1.5 text-left">
                {children}
            </div>

            {/* On a narrow sheet the actions sit in the corner, beside the first line only, so a long title gets the full width below them. */}
            <div className="flex shrink-0 items-center gap-1 max-lg:absolute max-lg:right-3 max-lg:top-3">
                {canEditYaml ? (
                    <>
                        <Tooltip content="Edit YAML" asChild>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                className="text-muted-foreground"
                                onClick={() => setYamlEditorOpen(true)}
                                aria-label="Edit YAML"
                            >
                                <FileCode className="h-4 w-4" aria-hidden="true" />
                            </Button>
                        </Tooltip>
                        {yamlEditorOpen ? (
                            <React.Suspense fallback={null}>
                                <YamlEditorDialog
                                    open={yamlEditorOpen}
                                    onOpenChange={setYamlEditorOpen}
                                    resourceType={resourceKind!}
                                    name={resourceName!}
                                    namespace={namespace!}
                                    group={group}
                                    version={version}
                                    onSuccess={onYamlSuccess}
                                />
                            </React.Suspense>
                        ) : null}
                    </>
                ) : null}

                <Tooltip content={isMaximized ? "Restore width" : "Maximize"} asChild>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        className="hidden text-muted-foreground md:inline-flex"
                        onClick={toggleMaximize}
                        aria-label={isMaximized ? "Restore width" : "Maximize"}
                        aria-pressed={isMaximized}
                    >
                        {isMaximized
                            ? <Minimize2 className="h-4 w-4" aria-hidden="true" />
                            : <Maximize2 className="h-4 w-4" aria-hidden="true" />}
                    </Button>
                </Tooltip>

                <DialogPrimitive.Close asChild>
                    <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Close" data-sheet-close="">
                        <X className="h-4 w-4" aria-hidden="true" />
                    </Button>
                </DialogPrimitive.Close>
            </div>
        </div>
    )
}
SheetHeader.displayName = "SheetHeader"

const SheetFooter = ({
    className,
    ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
    <div
        className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
        {...props}
    />
)
SheetFooter.displayName = "SheetFooter"

const SheetTitle = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Title>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Title
        ref={ref}
        className={cn("text-lg font-semibold leading-6 text-foreground [overflow-wrap:anywhere]", className)}
        {...props}
    />
))
SheetTitle.displayName = DialogPrimitive.Title.displayName

const SheetDescription = React.forwardRef<
    React.ElementRef<typeof DialogPrimitive.Description>,
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
    <DialogPrimitive.Description
        ref={ref}
        className={cn("text-sm text-muted-foreground [overflow-wrap:anywhere]", className)}
        {...props}
    />
))
SheetDescription.displayName = DialogPrimitive.Description.displayName

export {
    Sheet,
    SheetPortal,
    SheetOverlay,
    SheetTrigger,
    SheetClose,
    SheetContent,
    SheetHeader,
    SheetFooter,
    SheetTitle,
    SheetDescription,
}
