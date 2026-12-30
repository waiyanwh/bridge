import { useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { ChevronRight, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { ContextSwitcher } from '@/components/ContextSwitcher'
import { TunnelsMenu } from '@/components/tunnels'
import { Kbd, MOD_KEY } from '@/components/ui/kbd'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Tooltip } from '@/components/ui/tooltip'
import { useIsDesktop } from '@/hooks'
import { cn } from '@/lib/utils'
import { appRoutes, isRouteActive, navigationGroups, type AppRoute } from '@/routes'
import { useUIStore } from '@/store'

const settingsRoute = appRoutes.find((route) => route.path === '/settings')

// Navigation is used constantly, so none of it animates: hover, selection and collapsing are immediate.
const itemBase =
    'flex items-center rounded-md text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface'
const itemIdle = 'text-muted-foreground hover:bg-muted hover:text-foreground'
const itemActive = 'bg-accent font-medium text-accent-foreground'

function BridgeMark({ className }: { className?: string }) {
    return (
        <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground', className)}>
            <svg viewBox="0 0 32 32" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                <path d="M6 21v-4a10 10 0 0 1 20 0v4" />
                <path d="M4.5 21.5h23M11 21v-6.6M16 21v-8.2M21 21v-6.6" />
            </svg>
        </span>
    )
}

interface NavProps {
    expanded: boolean
    onNavigate?: () => void
}

function preloadProps(route: AppRoute) {
    // Fetch the page's code while the pointer is still travelling to the link.
    return { onPointerEnter: route.preload, onFocus: route.preload }
}

function TopLevelLink({ route, expanded, onNavigate }: NavProps & { route: AppRoute }) {
    const { pathname } = useLocation()
    const link = (
        <NavLink
            to={route.path}
            end={route.path === '/'}
            onClick={onNavigate}
            aria-label={expanded ? undefined : route.label}
            {...preloadProps(route)}
            // A string, not NavLink's function form: the tooltip merges class names and would turn a function into text.
            className={cn(
                itemBase,
                'h-9 gap-2.5',
                expanded ? 'px-2.5' : 'w-9 justify-center',
                isRouteActive(pathname, route.path) ? itemActive : itemIdle
            )}
        >
            <route.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {expanded ? <span className="truncate">{route.label}</span> : null}
        </NavLink>
    )
    return expanded ? link : <Tooltip content={route.label} side="right" asChild>{link}</Tooltip>
}

interface GroupProps extends NavProps {
    group: (typeof navigationGroups)[number]
    containsActive: boolean
}

function ExpandedGroup({ group, containsActive, onNavigate }: GroupProps) {
    const stored = useUIStore((state) => state.navGroups[group.category])
    const setNavGroupOpen = useUIStore((state) => state.setNavGroupOpen)
    // Until someone chooses otherwise: workloads are open, and so is wherever the current page lives.
    const isOpen = stored ?? (containsActive || group.category === 'Workloads')
    const panelId = `nav-group-${group.category.toLowerCase()}`

    return (
        <div>
            <button
                type="button"
                onClick={() => setNavGroupOpen(group.category, !isOpen)}
                aria-expanded={isOpen}
                aria-controls={panelId}
                className={cn(
                    itemBase,
                    'h-9 w-full gap-2.5 px-2.5 font-medium',
                    // A closed group still shows that the current page is inside it.
                    containsActive && !isOpen ? itemActive : cn(itemIdle, containsActive && 'text-foreground')
                )}
            >
                <group.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="flex-1 truncate text-left">{group.category}</span>
                <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 opacity-60', isOpen && 'rotate-90')} aria-hidden="true" />
            </button>
            {isOpen ? (
                <ul id={panelId} className="ml-[1.0625rem] mt-0.5 space-y-0.5 border-l pl-2">
                    {group.items.map((item) => (
                        <li key={item.path}>
                            <NavLink
                                to={item.path}
                                onClick={onNavigate}
                                {...preloadProps(item)}
                                className={({ isActive }) => cn(itemBase, 'h-8 px-2.5', isActive ? itemActive : itemIdle)}
                            >
                                <span className="truncate">{item.label}</span>
                            </NavLink>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    )
}

function RailGroup({ group, containsActive }: GroupProps) {
    const [open, setOpen] = useState(false)

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <Tooltip content={open ? null : group.category} side="right" asChild>
                <PopoverTrigger asChild>
                    <button
                        type="button"
                        aria-label={group.category}
                        className={cn(itemBase, 'h-9 w-9 justify-center', containsActive ? itemActive : itemIdle)}
                    >
                        <group.icon className="h-4 w-4" aria-hidden="true" />
                    </button>
                </PopoverTrigger>
            </Tooltip>
            <PopoverContent side="right" align="start" sideOffset={10} className="w-56 p-1.5">
                <p className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">{group.category}</p>
                <ul className="space-y-0.5">
                    {group.items.map((item) => (
                        <li key={item.path}>
                            <NavLink
                                to={item.path}
                                onClick={() => setOpen(false)}
                                {...preloadProps(item)}
                                className={({ isActive }) => cn(itemBase, 'h-8 gap-2.5 px-2', isActive ? itemActive : itemIdle)}
                            >
                                <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                                <span className="truncate">{item.label}</span>
                            </NavLink>
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    )
}

function Navigation({ expanded, onNavigate }: NavProps) {
    const { pathname } = useLocation()
    const navRef = useRef<HTMLElement>(null)

    useEffect(() => {
        // The current page can be below the fold, after a reload or when it was opened from elsewhere.
        navRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
    }, [pathname, expanded])

    return (
        <nav
            ref={navRef}
            aria-label="Primary"
            className={cn('min-h-0 flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden overscroll-contain py-2', expanded ? 'px-2' : 'px-[0.625rem]')}
        >
            {navigationGroups.map((group) => {
                if (group.items.length === 1) {
                    return <TopLevelLink key={group.category} route={group.items[0]} expanded={expanded} onNavigate={onNavigate} />
                }
                const containsActive = group.items.some((item) => isRouteActive(pathname, item.path))
                const Group = expanded ? ExpandedGroup : RailGroup
                return (
                    <Group
                        key={group.category}
                        group={group}
                        containsActive={containsActive}
                        expanded={expanded}
                        onNavigate={onNavigate}
                    />
                )
            })}
        </nav>
    )
}

function SidebarBody({ expanded, onNavigate, onCollapse, inSheet = false }: NavProps & { onCollapse?: () => void; inSheet?: boolean }) {
    return (
        <>
            <div className={cn('flex h-topbar shrink-0 items-center border-b', expanded ? 'justify-between px-3' : 'justify-center')}>
                <NavLink
                    to="/"
                    onClick={onNavigate}
                    aria-label="Bridge overview"
                    className="flex items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                    <BridgeMark />
                    {expanded ? <span className="text-[0.9375rem] font-semibold tracking-tight">Bridge</span> : null}
                </NavLink>
                {inSheet ? (
                    <SheetClose asChild>
                        <button type="button" aria-label="Close navigation" className={cn(itemBase, itemIdle, 'h-9 w-9 justify-center')}>
                            <X className="h-4 w-4" aria-hidden="true" />
                        </button>
                    </SheetClose>
                ) : null}
            </div>

            <div className={cn('shrink-0 border-b py-2', expanded ? 'px-2' : 'px-[0.625rem]')}>
                <ContextSwitcher expanded={expanded} />
            </div>

            <Navigation expanded={expanded} onNavigate={onNavigate} />

            <div className={cn('shrink-0 space-y-0.5 border-t py-2', expanded ? 'px-2' : 'px-[0.625rem]')}>
                <TunnelsMenu expanded={expanded} />
                {settingsRoute ? <TopLevelLink route={settingsRoute} expanded={expanded} onNavigate={onNavigate} /> : null}
                {onCollapse ? (
                    <Tooltip
                        side="right"
                        asChild
                        content={
                            <span className="inline-flex items-center gap-1.5">
                                {expanded ? 'Collapse sidebar' : 'Expand sidebar'}
                                <span className="inline-flex gap-0.5"><Kbd>{MOD_KEY}</Kbd><Kbd>B</Kbd></span>
                            </span>
                        }
                    >
                        <button
                            type="button"
                            onClick={onCollapse}
                            aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
                            aria-keyshortcuts="Meta+B Control+B"
                            className={cn(itemBase, itemIdle, 'h-9 gap-2.5', expanded ? 'w-full px-2.5' : 'w-9 justify-center')}
                        >
                            {expanded
                                ? <PanelLeftClose className="h-4 w-4 shrink-0" aria-hidden="true" />
                                : <PanelLeftOpen className="h-4 w-4 shrink-0" aria-hidden="true" />}
                            {expanded ? <span className="truncate">Collapse</span> : null}
                        </button>
                    </Tooltip>
                ) : null}
            </div>
        </>
    )
}

export function Sidebar() {
    const isExpanded = useUIStore((state) => state.isSidebarExpanded)
    const toggleSidebar = useUIStore((state) => state.toggleSidebar)
    const isMobileNavOpen = useUIStore((state) => state.isMobileNavOpen)
    const setMobileNavOpen = useUIStore((state) => state.setMobileNavOpen)
    const isDesktop = useIsDesktop()

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key.toLowerCase() !== 'b' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
            const target = event.target as HTMLElement | null
            // Leave the shortcut to editors and terminals, where Ctrl+B means something else.
            if (target?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, .xterm')) return
            event.preventDefault()
            toggleSidebar()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
    }, [toggleSidebar])

    useEffect(() => {
        // The drawer only exists on narrow screens; do not leave it open behind a resized window.
        if (isDesktop && isMobileNavOpen) setMobileNavOpen(false)
    }, [isDesktop, isMobileNavOpen, setMobileNavOpen])

    return (
        <>
            {/* The width changes in one step: animating it would re-lay-out the whole page on every frame. */}
            <aside
                className={cn('hidden shrink-0 flex-col border-r bg-surface md:flex', isExpanded ? 'w-sidebar' : 'w-rail')}
                aria-label="Sidebar"
            >
                <SidebarBody expanded={isExpanded} onCollapse={toggleSidebar} />
            </aside>

            <Sheet open={isMobileNavOpen && !isDesktop} onOpenChange={setMobileNavOpen}>
                <SheetContent
                    side="left"
                    className="flex w-[min(18rem,calc(100vw-3.5rem))] flex-col overflow-hidden bg-surface p-0 md:w-72"
                >
                    <SheetTitle className="sr-only">Navigation</SheetTitle>
                    <SheetDescription className="sr-only">Move between pages and switch clusters.</SheetDescription>
                    <SidebarBody expanded inSheet onNavigate={() => setMobileNavOpen(false)} />
                </SheetContent>
            </Sheet>
        </>
    )
}
