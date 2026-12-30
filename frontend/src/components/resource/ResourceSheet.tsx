import { useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { CopyButton } from '@/components/ui/copy-button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { InlineAlert } from '@/components/ui/state'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

export interface ResourceSheetTab {
    value: string
    label: string
    content: ReactNode
    /** The content fills the panel and scrolls on its own (logs, terminals). No padding is added. */
    flush?: boolean
}

interface ResourceSheetProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Kind in the singular, as a person would say it: "Deployment", "Config map". */
    kind: string
    icon?: LucideIcon
    name: string
    namespace?: string
    /** Status shown under the name, usually a `StatusDot`. */
    status?: ReactNode
    /** Enables Edit YAML. `resourceType` is the kind as the YAML API expects it, e.g. `deployments`. */
    yaml?: { resourceType: string; group?: string; version?: string; onSuccess?: () => void }
    /** Buttons that act on the resource. They sit in a bar under the header. */
    actions?: ReactNode
    /** Overrides where focus goes when the sheet closes; prevent the default to move it yourself. */
    onCloseAutoFocus?: (event: Event) => void
    /** True when the resource has left the list it was opened from. */
    isGone?: boolean
    tabs?: ResourceSheetTab[]
    /** Body for sheets without tabs. */
    children?: ReactNode
}

/**
 * The frame every detail sheet shares: what it is and where, its status, the actions, then the
 * content. Keeping the frame in one place is what makes a pod and a secret read the same way.
 */
export function ResourceSheet({
    open,
    onOpenChange,
    kind,
    icon: Icon,
    name,
    namespace,
    status,
    yaml,
    actions,
    onCloseAutoFocus,
    isGone = false,
    tabs,
    children,
}: ResourceSheetProps) {
    const resourceId = `${namespace ?? ''}/${name}`
    // Remembered per resource, so opening another row starts on its first tab.
    const [tabState, setTabState] = useState<{ resource: string; value: string } | null>(null)
    const activeTab = tabState?.resource === resourceId && tabs?.some((tab) => tab.value === tabState.value)
        ? tabState.value
        : tabs?.[0]?.value

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="flex flex-col gap-0 overflow-hidden p-0" onCloseAutoFocus={onCloseAutoFocus}>
                <SheetHeader
                    className="mb-0 shrink-0 border-b px-5 py-4"
                    resourceKind={yaml?.resourceType}
                    resourceName={yaml ? name : undefined}
                    namespace={yaml ? namespace ?? '' : undefined}
                    group={yaml?.group}
                    version={yaml?.version}
                    onYamlSuccess={yaml?.onSuccess}
                >
                    {/* On a narrow sheet this line shares its row with the header's actions and is as tall as they are. */}
                    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground max-lg:-mt-1 max-lg:min-h-8 max-lg:pr-28 [@media(pointer:coarse)]:max-lg:min-h-11">
                        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
                        <span className="shrink-0">{kind}</span>
                        {namespace ? (
                            <>
                                <span aria-hidden="true">·</span>
                                <span className="min-w-0 font-mono max-lg:[overflow-wrap:anywhere] lg:truncate" title={namespace}>{namespace}</span>
                            </>
                        ) : null}
                    </p>
                    <div className="flex min-w-0 items-start gap-1">
                        <SheetTitle className="min-w-0 font-mono text-base">{name}</SheetTitle>
                        <CopyButton value={name} label={`Copy ${kind.toLowerCase()} name`} className="-my-1 shrink-0 [@media(pointer:coarse)]:-my-2.5" />
                    </div>
                    <SheetDescription className="sr-only">
                        Details of {kind.toLowerCase()} {name}{namespace ? ` in namespace ${namespace}` : ''}.
                    </SheetDescription>
                    {status ? <div className="pt-0.5">{status}</div> : null}
                </SheetHeader>

                {isGone ? (
                    <InlineAlert tone="warning" className="shrink-0 rounded-none border-x-0 border-t-0 px-5">
                        This {kind.toLowerCase()} no longer exists. You are looking at its last known state.
                    </InlineAlert>
                ) : null}

                {actions ? (
                    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/30 px-5 py-2.5">{actions}</div>
                ) : null}

                {tabs && tabs.length > 0 ? (
                    <Tabs
                        value={activeTab}
                        onValueChange={(value) => setTabState({ resource: resourceId, value })}
                        className="min-h-0 flex-1"
                    >
                        <TabsList className="px-3">
                            {tabs.map((tab) => (
                                <TabsTrigger key={tab.value} value={tab.value}>{tab.label}</TabsTrigger>
                            ))}
                        </TabsList>
                        {tabs.map((tab) => (
                            <TabsContent
                                key={tab.value}
                                value={tab.value}
                                className={cn(tab.flush ? 'flex flex-col overflow-hidden' : 'overflow-y-auto overscroll-contain p-5')}
                            >
                                {tab.content}
                            </TabsContent>
                        ))}
                    </Tabs>
                ) : (
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">{children}</div>
                )}
            </SheetContent>
        </Sheet>
    )
}

/** Vertical rhythm for the sections inside a sheet tab. */
export function SheetSections({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn('space-y-6', className)}>{children}</div>
}
