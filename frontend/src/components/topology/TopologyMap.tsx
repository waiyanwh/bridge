import { useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type UIEvent } from 'react'
import { replaceEqualDeep } from '@tanstack/react-query'
import { Maximize, Search, SearchX, X, ZoomIn, ZoomOut } from 'lucide-react'
import ReactFlow, {
    Background,
    BackgroundVariant,
    MiniMap,
    ReactFlowProvider,
    useReactFlow,
    useStore,
    type Edge,
    type Node,
    type ReactFlowState,
} from 'reactflow'
import 'reactflow/dist/base.css'
import './topology.css'
import type { TopologyData } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/state'
import { Tooltip } from '@/components/ui/tooltip'
import { useTheme, type ResolvedTheme } from '@/context/ThemeContext'
import { useMediaQuery } from '@/hooks'
import { formatCount } from '@/lib/format'
import { tokenToHex } from '@/lib/theme'
import { cn } from '@/lib/utils'
import {
    buildTopologyModel,
    filterTopologyModel,
    fitsTwoStacks,
    fitZoom,
    GROUP_ROW,
    GROUP_ROW_TOUCH,
    initialViewport,
    layoutTopology,
    MAX_ZOOM,
    overviewViewport,
    overviewZoom,
    READABLE_ZOOM,
    type MapEdge,
    type MapNode,
    type ResourceKind,
    type TopologyLayout,
    type TopologyModel,
} from './model'
import { KIND_META, TOPOLOGY_NODE_TYPES, TopologyActionsContext, type TopologyActions, type TopologyTarget } from './TopologyNodes'

interface TopologyMapProps {
    data: TopologyData
    namespace: string
    /** The resource whose details are open, to keep it highlighted behind the sheet. */
    activeId: string | null
    /** The resource that was clicked and is still being looked up. */
    pendingId: string | null
    onOpen: (target: TopologyTarget) => void
    className?: string
}

const KINDS: ResourceKind[] = ['ingress', 'service', 'deployment', 'pod']
/** Room to move past the edge of the map, in map units. */
const EXTENT_MARGIN = 240
/** Past this many nodes only those in view are rendered. Keyboard users then reach the rest through the search. */
const RENDER_ALL_LIMIT = 600
/** Width of the frame (px) from which the overview fits beside the last column. In a narrower one it would cover cards. */
const OVERVIEW_MIN_WIDTH = 970

interface MapColors {
    edge: string
    brokenEdge: string
    grid: string
    mask: string
    kinds: Record<ResourceKind, string>
}

/** Colours for the parts React Flow draws itself, read from the tokens of the theme in use. */
function readColors(_theme: ResolvedTheme): MapColors {
    return {
        edge: tokenToHex('--muted-foreground'),
        brokenEdge: tokenToHex('--status-danger'),
        grid: tokenToHex('--border'),
        // Background at 70%: dims what lies outside the visible part of the overview.
        mask: `${tokenToHex('--background')}b3`,
        kinds: {
            ingress: tokenToHex(KIND_META.ingress.token),
            service: tokenToHex(KIND_META.service.token),
            deployment: tokenToHex(KIND_META.deployment.token),
            pod: tokenToHex(KIND_META.pod.token),
        },
    }
}

/**
 * The model of the current answer. Parts that did not change keep their identity: the map is
 * refreshed on a timer, and an answer that says the same (only the ages have grown) may not lay it
 * out again.
 */
function useTopologyModel(data: TopologyData): TopologyModel {
    const previous = useRef<TopologyModel | undefined>(undefined)
    const model = useMemo(() => replaceEqualDeep(previous.current, buildTopologyModel(data)), [data])
    useLayoutEffect(() => {
        previous.current = model
    }, [model])
    return model
}

/**
 * How ingresses, services, deployments and pods of one namespace relate. Read-only: nothing can be
 * dragged or connected, every resource is a button that opens its details.
 */
export function TopologyMap({ data, namespace, activeId, pendingId, onOpen, className }: TopologyMapProps) {
    const [search, setSearch] = useState('')
    const deferredSearch = useDeferredValue(search)
    const [shown, setShown] = useState<ReadonlyMap<string, number>>(() => new Map())
    // Node sizes are fixed in rem, so the layout has to know how large a rem is for this user.
    const [scale] = useState(() => (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16)

    const rowHeight = useMediaQuery('(pointer: coarse)') ? GROUP_ROW_TOUCH : GROUP_ROW
    const sectionRef = useRef<HTMLElement>(null)
    const [twoStacks, setTwoStacks] = useState(false)

    // Only crossing the threshold changes the layout, not every step of a window resize. Measured before the first paint.
    useLayoutEffect(() => {
        const section = sectionRef.current
        if (!section) return
        const measure = () => setTwoStacks(fitsTwoStacks(section.clientWidth, scale))
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(section)
        return () => observer.disconnect()
    }, [scale])

    const model = useTopologyModel(data)
    const visible = useMemo(() => filterTopologyModel(model, deferredSearch), [model, deferredSearch])
    const layout = useMemo(
        () => layoutTopology(visible, shown, scale, { rowHeight, twoStacks }),
        [visible, shown, scale, rowHeight, twoStacks],
    )
    const isFiltered = deferredSearch.trim() !== ''

    return (
        <ReactFlowProvider>
            <section
                ref={sectionRef}
                aria-label={`Topology of ${namespace}`}
                className={cn('flex min-h-0 flex-col overflow-hidden rounded-lg border bg-surface', className)}
            >
                <MapToolbar
                    model={model}
                    search={search}
                    onSearch={setSearch}
                    matchCount={isFiltered ? visible.nodes.length : null}
                    layout={layout}
                />
                {visible.nodes.length === 0 ? (
                    <EmptyState
                        className="flex-1"
                        icon={SearchX}
                        title={`Nothing on the map matches "${search.trim()}"`}
                        description="The search looks at the names of ingresses, services, deployments and pods, and at pod statuses."
                        action={<Button variant="outline" size="sm" onClick={() => setSearch('')}>Clear search</Button>}
                    />
                ) : (
                    <MapCanvas
                        namespace={namespace}
                        layout={layout}
                        edges={visible.edges}
                        shown={shown}
                        onShownChange={setShown}
                        // A search, or a frame that gained or lost its second stack, shows a different map; it opens the way a new one does.
                        viewKey={`${twoStacks ? 2 : 1}:${deferredSearch.trim().toLowerCase()}`}
                        activeId={activeId}
                        pendingId={pendingId}
                        onOpen={onOpen}
                    />
                )}
            </section>
        </ReactFlowProvider>
    )
}

/* ------------------------------------------------------------------------------------ toolbar */

const zoomSelector = (state: ReactFlowState) => state.transform[2]
const minZoomSelector = (state: ReactFlowState) => state.minZoom
const sizeSelector = (state: ReactFlowState) => `${state.width}x${state.height}`

interface MapToolbarProps {
    model: TopologyModel
    search: string
    onSearch: (value: string) => void
    /** Nodes left by the search, or `null` when nothing is being searched. */
    matchCount: number | null
    layout: TopologyLayout
}

/**
 * Counts per kind (which double as the colour key), the search, and the zoom controls. It comes
 * before the map in the page, so the controls are reached by keyboard without tabbing through every node.
 */
function MapToolbar({ model, search, onSearch, matchCount, layout }: MapToolbarProps) {
    const flow = useReactFlow()
    const zoom = useStore(zoomSelector)
    const minZoom = useStore(minZoomSelector)
    // Read through the store so the button follows the frame's size.
    const frame = useStore(sizeSelector)
    const hasCanvas = frame !== '0x0' && layout.nodes.length > 0

    const searchRef = useRef<HTMLInputElement>(null)

    const clearSearch = () => {
        onSearch('')
        // The button that was pressed is about to disappear; without this keyboard focus would be lost.
        searchRef.current?.focus()
    }

    const showAll = () => {
        const [width, height] = frame.split('x').map(Number)
        flow.setViewport(overviewViewport(layout, width, height))
    }

    return (
        <div className="flex shrink-0 flex-col gap-x-4 gap-y-2 border-b px-3 py-2 lg:flex-row lg:items-center lg:justify-between">
            <ul className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="What the map shows">
                {KINDS.map((kind) => {
                    const { icon: Icon, color, noun } = KIND_META[kind]
                    return (
                        <li key={kind} className="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums">
                            <Icon className={cn('h-3.5 w-3.5 shrink-0', color)} aria-hidden="true" />
                            {model.unavailable.includes(kind) ? `${noun.other} not available` : formatCount(model.counts[kind], noun)}
                        </li>
                    )
                })}
                <li className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span className="w-5 border-t border-muted-foreground" aria-hidden="true" />
                    routes to
                </li>
                <li className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span className="w-5 border-t border-dashed border-muted-foreground" aria-hidden="true" />
                    owns
                </li>
            </ul>

            <div className="flex shrink-0 items-center gap-2">
                <div className="relative min-w-0 flex-1 lg:w-60 lg:flex-none">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input
                        ref={searchRef}
                        type="search"
                        value={search}
                        onChange={(event) => onSearch(event.target.value)}
                        placeholder="Find on map…"
                        aria-label="Find a resource on the map"
                        className={cn('h-8 pl-9 [&::-webkit-search-cancel-button]:hidden [@media(pointer:coarse)]:h-11', search && 'pr-9')}
                        spellCheck={false}
                        autoComplete="off"
                    />
                    {search ? (
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            className="absolute right-0 top-1/2 -translate-y-1/2 text-muted-foreground"
                            onClick={clearSearch}
                            aria-label="Clear search"
                        >
                            <X className="h-4 w-4" aria-hidden="true" />
                        </Button>
                    ) : null}
                    <span className="sr-only" aria-live="polite">
                        {matchCount === null ? '' : `${formatCount(matchCount, MAP_NODE_NOUN)} shown`}
                    </span>
                </div>
                <div className="flex shrink-0 items-center">
                    <Tooltip content="Zoom out" asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Zoom out"
                            disabled={!hasCanvas || zoom <= minZoom + 0.001}
                            onClick={() => flow.zoomOut()}
                        >
                            <ZoomOut className="h-4 w-4" aria-hidden="true" />
                        </Button>
                    </Tooltip>
                    <Tooltip content="Zoom in" asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Zoom in"
                            disabled={!hasCanvas || zoom >= MAX_ZOOM - 0.001}
                            onClick={() => flow.zoomIn()}
                        >
                            <ZoomIn className="h-4 w-4" aria-hidden="true" />
                        </Button>
                    </Tooltip>
                    <Tooltip content="Fit the map in view" asChild>
                        <Button variant="ghost" size="icon-sm" aria-label="Fit the map in view" disabled={!hasCanvas} onClick={showAll}>
                            <Maximize className="h-4 w-4" aria-hidden="true" />
                        </Button>
                    </Tooltip>
                </div>
            </div>
        </div>
    )
}

const MAP_NODE_NOUN = { one: 'box', other: 'boxes' }

/* ------------------------------------------------------------------------------------- canvas */

interface MapCanvasProps {
    namespace: string
    layout: TopologyLayout
    edges: MapEdge[]
    shown: ReadonlyMap<string, number>
    onShownChange: (next: ReadonlyMap<string, number>) => void
    viewKey: string
    activeId: string | null
    pendingId: string | null
    onOpen: (target: TopologyTarget) => void
}

function MapCanvas(props: MapCanvasProps) {
    const frameRef = useRef<HTMLDivElement>(null)
    const [size, setSize] = useState<{ width: number; height: number } | null>(null)

    // The first view depends on the frame's size, so the map is drawn once that is known (before the first paint).
    useLayoutEffect(() => {
        const frame = frameRef.current
        if (!frame) return
        const measure = () => {
            const next = { width: frame.clientWidth, height: frame.clientHeight }
            setSize((current) => (current && current.width === next.width && current.height === next.height ? current : next))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(frame)
        return () => observer.disconnect()
    }, [])

    return (
        <div ref={frameRef} className="topology-map relative min-h-0 flex-1 bg-background">
            {size && size.width > 0 && size.height > 0 ? <Flow {...props} width={size.width} height={size.height} /> : null}
        </div>
    )
}

function nodeLabel(node: MapNode): string {
    if (node.type === 'pods') return formatCount(node.pods.length, KIND_META.pod.noun)
    return `${KIND_META[node.type].label.toLowerCase()} ${node.name}`
}

type MapNodeData = { node: MapNode; shown: number }

/** The small overview in the corner. Only there when part of the map is out of view: otherwise it repeats the map and covers it. */
function Overview({ whole, colors }: { whole: number; colors: MapColors }) {
    const zoomedIn = useStore((state: ReactFlowState) => state.transform[2] > whole * 1.02)
    if (!zoomedIn) return null
    return (
        <MiniMap
            pannable
            zoomable
            ariaLabel="Overview of the map"
            nodeColor={(node: Node<MapNodeData>) => colors.kinds[node.data.node.type === 'pods' ? 'pod' : node.data.node.type]}
            nodeStrokeWidth={0}
            nodeBorderRadius={6}
            maskColor={colors.mask}
        />
    )
}

function Flow({
    namespace, layout, edges, shown, onShownChange, viewKey, activeId, pendingId, onOpen, width, height,
}: MapCanvasProps & { width: number; height: number }) {
    const flow = useReactFlow()
    const { resolvedTheme } = useTheme()
    // Read again whenever the theme changes: that is what gives the tokens new values.
    const colors = useMemo(() => readColors(resolvedTheme), [resolvedTheme])
    const [firstView] = useState(() => initialViewport(layout, width, height))

    const nodes = useMemo<Node<MapNodeData>[]>(() => layout.nodes.map((entry) => ({
        id: entry.node.id,
        type: entry.node.type === 'pods' ? 'pods' : 'resource',
        position: { x: entry.x, y: entry.y },
        data: { node: entry.node, shown: shown.get(entry.node.id) ?? 0 },
        // The layout decides the size; the node fills it. React Flow measures the element itself.
        style: { width: entry.width, height: entry.height },
    })), [layout, shown])

    // Read aloud for each line; React Flow would read out the ids otherwise.
    const nodeLabels = useMemo(() => new Map(layout.nodes.map(({ node }) => [node.id, nodeLabel(node)])), [layout])

    const flowEdges = useMemo<Edge[]>(() => edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        ariaLabel: `${nodeLabels.get(edge.source)} ${edge.relation === 'owns' ? 'owns' : 'routes to'} ${nodeLabels.get(edge.target)}`,
        focusable: false,
        interactionWidth: 0,
        style: {
            stroke: edge.broken ? colors.brokenEdge : colors.edge,
            strokeWidth: 1.25,
            strokeDasharray: edge.relation === 'owns' || edge.broken ? '5 4' : undefined,
        },
    })), [edges, colors, nodeLabels])

    // A search shows another map: open it like a new one. Skipped on mount, where `defaultViewport` has done it.
    const lastViewKey = useRef(viewKey)
    useLayoutEffect(() => {
        if (lastViewKey.current === viewKey) return
        lastViewKey.current = viewKey
        flow.setViewport(initialViewport(layout, width, height))
    }, [viewKey, layout, width, height, flow])

    // Opening a pod group makes its node taller and moves others. The node that was clicked stays where it is on screen.
    const anchor = useRef<{ id: string; x: number; y: number } | null>(null)
    useLayoutEffect(() => {
        const held = anchor.current
        if (!held) return
        anchor.current = null
        const moved = layout.nodes.find((entry) => entry.node.id === held.id)
        if (!moved) return
        const view = flow.getViewport()
        flow.setViewport({ x: view.x - (moved.x - held.x) * view.zoom, y: view.y - (moved.y - held.y) * view.zoom, zoom: view.zoom })
    }, [layout, flow])

    const showPods = useCallback((groupId: string, count: number) => {
        const current = layout.nodes.find((entry) => entry.node.id === groupId)
        if (current) anchor.current = { id: groupId, x: current.x, y: current.y }
        const next = new Map(shown)
        if (count > 0) next.set(groupId, count)
        else next.delete(groupId)
        onShownChange(next)
    }, [layout, shown, onShownChange])

    const actions = useMemo<TopologyActions>(
        () => ({ activeId, pendingId, open: onOpen, showPods }),
        [activeId, pendingId, onOpen, showPods],
    )

    // Everything is placed with a transform. If the browser scrolls one of React Flow's clipped
    // containers to reveal a focused node, the map and its pointer maths drift apart: undo it.
    const undoScroll = (event: UIEvent<HTMLDivElement>) => {
        const element = event.target
        if (element instanceof HTMLElement && (element.scrollLeft !== 0 || element.scrollTop !== 0)) element.scrollTo(0, 0)
    }

    // Keyboard focus on a node outside the frame moves the map just far enough to show it.
    const revealFocused = (event: FocusEvent<HTMLDivElement>) => {
        const frame = event.currentTarget
        const target = event.target
        if (!(target instanceof HTMLElement) || !target.closest('.react-flow__node')) return
        requestAnimationFrame(() => {
            if (document.activeElement !== target || !target.matches(':focus-visible')) return
            for (let element: HTMLElement | null = target; element && frame.contains(element); element = element.parentElement) {
                if (element.scrollLeft !== 0 || element.scrollTop !== 0) element.scrollTo(0, 0)
            }
            const box = frame.getBoundingClientRect()
            const rect = target.getBoundingClientRect()
            const margin = 16
            const shift = (start: number, end: number, from: number, to: number) =>
                start < from + margin ? from + margin - start : end > to - margin ? Math.max(to - margin - end, from + margin - start) : 0
            const dx = shift(rect.left, rect.right, box.left, box.right)
            const dy = shift(rect.top, rect.bottom, box.top, box.bottom)
            if (dx === 0 && dy === 0) return
            const view = flow.getViewport()
            flow.setViewport({ x: view.x + dx, y: view.y + dy, zoom: view.zoom })
        })
    }

    return (
        <TopologyActionsContext.Provider value={actions}>
            <ReactFlow
                nodes={nodes}
                edges={flowEdges}
                nodeTypes={TOPOLOGY_NODE_TYPES}
                defaultViewport={firstView}
                // Far enough out to see everything, and no further.
                minZoom={Math.min(READABLE_ZOOM, overviewZoom(layout, width, height))}
                maxZoom={MAX_ZOOM}
                translateExtent={[
                    [-EXTENT_MARGIN, -EXTENT_MARGIN],
                    [layout.width + EXTENT_MARGIN, layout.height + EXTENT_MARGIN],
                ]}
                nodesDraggable={false}
                nodesConnectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                elementsSelectable={false}
                // Scrolling moves the map, as it moves a page; pinch or Ctrl/Cmd + scroll zooms.
                panOnScroll
                // React Flow listens for these on the whole document and cancels the key press. With its
                // default for Space no button on the page could be pressed with the space bar.
                panActivationKeyCode={null}
                selectionKeyCode={null}
                multiSelectionKeyCode={null}
                deleteKeyCode={null}
                // Its hidden instructions ("press space to select, arrow keys to move") describe nothing this map does.
                disableKeyboardA11y
                zoomOnDoubleClick={false}
                onlyRenderVisibleElements={nodes.length > RENDER_ALL_LIMIT}
                attributionPosition="bottom-left"
                role="group"
                aria-label={`Map of ingresses, services, deployments and pods in ${namespace}`}
                onFocusCapture={revealFocused}
                onScrollCapture={undoScroll}
            >
                <Background variant={BackgroundVariant.Dots} gap={24} size={1.5} color={colors.grid} />
                {width >= OVERVIEW_MIN_WIDTH ? <Overview whole={fitZoom(layout, width, height)} colors={colors} /> : null}
            </ReactFlow>
        </TopologyActionsContext.Provider>
    )
}
