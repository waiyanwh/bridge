import dagre from 'dagre'
import type { TopologyData } from '@/api'
import { phaseTone, replicaTone, type StatusTone } from '@/lib/status'

/*
 * Turns the topology the API returns into what the map draws, and decides where everything goes.
 * Pure functions, so the map's behaviour on awkward clusters can be tested without a browser.
 *
 * The API sends one node per ingress, service, deployment and pod, and one edge per relation.
 * Drawn as it comes, a namespace with 1,500 pods is 1,500 boxes in a row. So pods that have the
 * same parents (selected by the same services, owned by the same deployment) are drawn as one
 * node that lists them: the picture then grows with the number of workloads, not of replicas.
 */

export type ResourceKind = 'ingress' | 'service' | 'deployment' | 'pod'

/** Columns of the map, left to right: ingresses, then services and deployments, then pods. */
type Layer = 0 | 1 | 2

export interface IngressNode {
    type: 'ingress'
    id: string
    layer: 0
    name: string
    hosts: string[]
}

export interface ServiceNode {
    type: 'service'
    id: string
    layer: 1
    name: string
    serviceType: string
    ports: string[]
    hasSelector: boolean
    /** Pods the service's selector matches, or `null` when pods could not be listed. */
    podCount: number | null
    /** An ingress routes to this name, but no such service exists in the namespace. */
    missing: boolean
    /** An ingress routes to this name, but services could not be listed, so it may or may not exist. */
    unverified: boolean
}

export interface DeploymentNode {
    type: 'deployment'
    id: string
    layer: 1
    name: string
    ready: number
    desired: number
}

export interface TopologyPod {
    id: string
    name: string
    status: string
    tone: StatusTone
}

export interface StatusCount {
    status: string
    count: number
    tone: StatusTone
}

export interface PodGroupNode {
    type: 'pods'
    id: string
    layer: 2
    /** Name used for ordering: the first pod's. */
    name: string
    /** Unhealthy pods first, then by name. */
    pods: TopologyPod[]
    /** How many pods are in each status, worst first. */
    statuses: StatusCount[]
    /** False for pods that no service on the map selects and no deployment on it owns. */
    hasParents: boolean
    /** Whether everything that can select or own pods could be listed. Without it, no parents means "unknown". */
    parentsKnown: boolean
}

export type MapNode = IngressNode | ServiceNode | DeploymentNode | PodGroupNode

export interface MapEdge {
    id: string
    source: string
    target: string
    /** `routes`: traffic goes from source to target. `owns`: a deployment and the pods it created. */
    relation: 'routes' | 'owns'
    /** The target does not exist. */
    broken: boolean
}

export interface TopologyModel {
    nodes: MapNode[]
    edges: MapEdge[]
    counts: Record<ResourceKind, number>
    /** Kinds that could not be listed. Their count is 0 but unknown. */
    unavailable: ResourceKind[]
}

/** What the API calls each kind when it reports it as unavailable. */
const API_KIND: Record<ResourceKind, string> = { ingress: 'ingresses', service: 'services', deployment: 'deployments', pod: 'pods' }
/** Not on the map, but they tell which deployment owns a pod. */
const REPLICA_SETS = 'replicaSets'

const SEVERITY: Record<StatusTone, number> = { danger: 0, warning: 1, neutral: 2, info: 3, success: 4 }
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function text(value: unknown): string {
    return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
}

function list(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function count(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
}

const SERVICE_PREFIX = 'service-'

export function buildTopologyModel(data: TopologyData): TopologyModel {
    const counts: Record<ResourceKind, number> = { ingress: 0, service: 0, deployment: 0, pod: 0 }
    const nodes = new Map<string, MapNode>()
    const pods = new Map<string, TopologyPod>()
    const unlisted = new Set(data.unavailable ?? [])
    const canList = (kind: ResourceKind) => !unlisted.has(API_KIND[kind])
    const parentsKnown = canList('service') && canList('deployment') && !unlisted.has(REPLICA_SETS)

    for (const raw of data.nodes ?? []) {
        if (nodes.has(raw.id) || pods.has(raw.id)) continue
        const name = text(raw.data?.name) || text(raw.data?.label)
        if (!name) continue
        switch (raw.type) {
            case 'ingress':
                nodes.set(raw.id, { type: 'ingress', id: raw.id, layer: 0, name, hosts: list(raw.data.hosts) })
                counts.ingress += 1
                break
            case 'service': {
                const selector = raw.data.selector
                nodes.set(raw.id, {
                    type: 'service',
                    id: raw.id,
                    layer: 1,
                    name,
                    serviceType: text(raw.data.type),
                    ports: list(raw.data.ports),
                    hasSelector: typeof selector === 'object' && selector !== null && Object.keys(selector).length > 0,
                    podCount: canList('pod') ? 0 : null,
                    missing: false,
                    unverified: false,
                })
                counts.service += 1
                break
            }
            case 'deployment':
                nodes.set(raw.id, {
                    type: 'deployment',
                    id: raw.id,
                    layer: 1,
                    name,
                    ready: count(raw.data.readyCount ?? raw.data.ready),
                    desired: count(raw.data.desiredCount),
                })
                counts.deployment += 1
                break
            case 'pod': {
                const status = text(raw.data.status) || 'Unknown'
                pods.set(raw.id, { id: raw.id, name, status, tone: phaseTone(status) })
                counts.pod += 1
                break
            }
        }
    }

    const edges = new Map<string, MapEdge>()
    const podParents = new Map<string, Set<string>>()

    // The API repeats an edge for every ingress path to the same service, and names services that do not exist.
    for (const raw of data.edges ?? []) {
        const source = nodes.get(raw.source)
        if (!source) continue

        if (pods.has(raw.target)) {
            if (source.type !== 'service' && source.type !== 'deployment') continue
            let parents = podParents.get(raw.target)
            if (!parents) podParents.set(raw.target, (parents = new Set()))
            if (!parents.has(source.id) && source.type === 'service') source.podCount = (source.podCount ?? 0) + 1
            parents.add(source.id)
            continue
        }

        if (source.type !== 'ingress') continue
        let target = nodes.get(raw.target)
        if (!target && raw.target.startsWith(SERVICE_PREFIX) && raw.target.length > SERVICE_PREFIX.length) {
            // A broken reference is worth seeing: the ingress answers with an error for these paths.
            // It is only known to be broken when services could be listed.
            target = {
                type: 'service',
                id: raw.target,
                layer: 1,
                name: raw.target.slice(SERVICE_PREFIX.length),
                serviceType: '',
                ports: [],
                hasSelector: false,
                podCount: null,
                missing: canList('service'),
                unverified: !canList('service'),
            }
            nodes.set(target.id, target)
        }
        if (!target || target.type !== 'service') continue
        const id = `${source.id}>${target.id}`
        if (!edges.has(id)) edges.set(id, { id, source: source.id, target: target.id, relation: 'routes', broken: target.missing })
    }

    // Pods with the same parents become one node.
    const groups = new Map<string, TopologyPod[]>()
    for (const pod of pods.values()) {
        const signature = [...(podParents.get(pod.id) ?? [])].sort().join('|')
        const members = groups.get(signature)
        if (members) members.push(pod)
        else groups.set(signature, [pod])
    }

    for (const [signature, members] of groups) {
        members.sort((a, b) => SEVERITY[a.tone] - SEVERITY[b.tone] || byName(a.name, b.name))
        const tally = new Map<string, StatusCount>()
        for (const pod of members) {
            const entry = tally.get(pod.status)
            if (entry) entry.count += 1
            else tally.set(pod.status, { status: pod.status, count: 1, tone: pod.tone })
        }
        const id = `pods:${signature}`
        nodes.set(id, {
            type: 'pods',
            id,
            layer: 2,
            name: members.reduce((first, pod) => (byName(pod.name, first) < 0 ? pod.name : first), members[0].name),
            pods: members,
            statuses: [...tally.values()].sort((a, b) => SEVERITY[a.tone] - SEVERITY[b.tone] || b.count - a.count || byName(a.status, b.status)),
            hasParents: signature !== '',
            parentsKnown,
        })
        if (!signature) continue
        for (const parentId of signature.split('|')) {
            const parent = nodes.get(parentId)
            if (!parent) continue
            const edgeId = `${parentId}>${id}`
            edges.set(edgeId, {
                id: edgeId,
                source: parentId,
                target: id,
                relation: parent.type === 'deployment' ? 'owns' : 'routes',
                broken: false,
            })
        }
    }

    return {
        nodes: [...nodes.values()],
        edges: [...edges.values()],
        counts,
        unavailable: (Object.keys(API_KIND) as ResourceKind[]).filter((kind) => !canList(kind)),
    }
}

/** `['pods', 'services']` → `pods and services`. */
function joinWords(words: string[]): string {
    return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/**
 * What the map leaves out because it could not be listed, and why; `''` when nothing is missing.
 * "Not allowed to look" and "it failed this time" are told apart: only the second can pass by itself.
 */
export function unavailableNotice(data: TopologyData): string {
    // An ingress names the services it routes to, so those are drawn even when services cannot be listed.
    const named = (data.edges ?? []).some((edge) => edge.target.startsWith(SERVICE_PREFIX))
    const leftOut = (kinds: string[]) => (named && kinds.includes(API_KIND.service)
        ? 'so the map leaves them out, except for services that an ingress routes to.'
        : 'so the map leaves them out.')
    const unavailable = data.unavailable ?? []
    const forbidden = new Set(data.forbidden ?? [])
    const drawn = unavailable.filter((kind) => kind !== REPLICA_SETS)
    const denied = drawn.filter((kind) => forbidden.has(kind))
    const failed = drawn.filter((kind) => !forbidden.has(kind))

    const sentences: string[] = []
    if (denied.length > 0) sentences.push(`Your access does not include listing ${joinWords(denied)} in this namespace, ${leftOut(denied)}`)
    if (failed.length > 0) sentences.push(`Bridge could not list ${joinWords(failed)} this time, ${leftOut(failed)}`)
    // Only worth saying when the map has both ends of such a line.
    const has = (kind: ResourceKind) => (data.nodes ?? []).some((node) => node.type === kind)
    if (unavailable.includes(REPLICA_SETS) && has('deployment') && has('pod')) {
        sentences.push(`The map cannot show which deployment owns which pod: ${forbidden.has(REPLICA_SETS)
            ? 'your access does not include listing ReplicaSets.'
            : 'Bridge could not list ReplicaSets this time.'}`)
    }
    return sentences.join(' ')
}

/** What a node is called in a search: its name, and for a group of pods every pod in it. */
function matches(node: MapNode, query: string): boolean {
    if (node.type === 'pods') return node.pods.some((pod) => pod.name.toLowerCase().includes(query) || pod.status.toLowerCase().includes(query))
    return node.name.toLowerCase().includes(query)
}

/**
 * Narrows the map to what a search is about: the nodes that match, everything upstream and
 * downstream of them, and the other parents of the pods they reach. Searching for a deployment
 * shows its pods, the services that select them and the ingresses in front of those.
 */
export function filterTopologyModel(model: TopologyModel, search: string): TopologyModel {
    const query = search.trim().toLowerCase()
    if (!query) return model

    const forward = new Map<string, string[]>()
    const backward = new Map<string, string[]>()
    for (const edge of model.edges) {
        forward.set(edge.source, [...(forward.get(edge.source) ?? []), edge.target])
        backward.set(edge.target, [...(backward.get(edge.target) ?? []), edge.source])
    }
    const walk = (start: Iterable<string>, links: Map<string, string[]>, into: Set<string>) => {
        const queue = [...start]
        while (queue.length > 0) {
            const id = queue.pop() as string
            for (const next of links.get(id) ?? []) {
                if (!into.has(next)) {
                    into.add(next)
                    queue.push(next)
                }
            }
        }
    }

    const matched = model.nodes.filter((node) => matches(node, query)).map((node) => node.id)
    const keep = new Set(matched)
    walk(matched, forward, keep)
    walk([...keep], backward, keep)

    return {
        nodes: model.nodes.filter((node) => keep.has(node.id)),
        edges: model.edges.filter((edge) => keep.has(edge.source) && keep.has(edge.target)),
        counts: model.counts,
        unavailable: model.unavailable,
    }
}

/* ------------------------------------------------------------------ what a group of pods shows */

/** Groups up to this size list every pod; larger ones start as a summary by status. */
export const INLINE_POD_LIMIT = 5
/** Pods added each time a large group is opened further. */
export const POD_PAGE = 50
const SUMMARY_LINES = 4

export interface PodGroupView {
    /** Pods listed one by one. */
    pods: TopologyPod[]
    /** Status summary, shown instead of the pods while a large group is closed. */
    summary: StatusCount[]
    /** Pods not listed yet in an open group. */
    remaining: number
    /** Whether the group can be opened and closed, and which it is. */
    toggle: 'open' | 'closed' | null
    /** Lines the node needs under its header. */
    rows: number
}

/** `shown` is how many pods of a large group the user has asked to see; 0 keeps it closed. */
export function podGroupView(group: PodGroupNode, shown: number = 0): PodGroupView {
    const total = group.pods.length
    if (total <= INLINE_POD_LIMIT) return { pods: group.pods, summary: [], remaining: 0, toggle: null, rows: total }

    if (shown <= 0) {
        let summary = group.statuses
        if (summary.length > SUMMARY_LINES) {
            const rest = summary.slice(SUMMARY_LINES - 1)
            summary = [
                ...summary.slice(0, SUMMARY_LINES - 1),
                { status: 'in other states', count: rest.reduce((sum, entry) => sum + entry.count, 0), tone: rest[0].tone },
            ]
        }
        return { pods: [], summary, remaining: total, toggle: 'closed', rows: summary.length + 1 }
    }

    const pods = group.pods.slice(0, shown)
    const remaining = total - pods.length
    return { pods, summary: [], remaining, toggle: 'open', rows: pods.length + (remaining > 0 ? 1 : 0) + 1 }
}

/* ------------------------------------------------------------------------------------ layout */

/** Sizes at a 16px root font; `layoutTopology` scales them, so the map follows the user's font size. */
export const NODE_WIDTH = 264
export const RESOURCE_HEIGHT = 76
export const GROUP_HEADER = 40
export const GROUP_ROW = 28
/** Row height on touch screens, where index.css makes every button at least this tall. */
export const GROUP_ROW_TOUCH = 44
export const GROUP_FOOTER = 8
const LAYER_GAP = 96
const NODE_GAP = 16
const BLOCK_GAP = 48
const STACK_GAP = 120
const LAYER_X = [0, NODE_WIDTH + LAYER_GAP, 2 * (NODE_WIDTH + LAYER_GAP)]
const BLOCK_WIDTH = LAYER_X[2] + NODE_WIDTH
/** Unconnected nodes are laid out in rows of this many per column. */
const LOOSE_ROWS = 10
/** Above this, a connected group of nodes is stacked instead of handed to dagre, whose cost grows faster than the graph. */
const DAGRE_LIMIT = 500
/** Shape the layout aims for, close to the map's frame on a laptop. */
const TARGET_ASPECT = 1.7

export interface PlacedNode {
    node: MapNode
    x: number
    y: number
    width: number
    height: number
}

export interface TopologyLayout {
    nodes: PlacedNode[]
    width: number
    height: number
}

type HeightOf = (node: MapNode) => number

function nodeHeight(node: MapNode, shown: ReadonlyMap<string, number>, rowHeight: number): number {
    if (node.type !== 'pods') return RESOURCE_HEIGHT
    return GROUP_HEADER + podGroupView(node, shown.get(node.id)).rows * rowHeight + GROUP_FOOTER
}

interface Block {
    nodes: PlacedNode[]
    height: number
}

/** Stacks nodes top to bottom in their column, pushing down any that would overlap. */
function settleColumns(placed: PlacedNode[]): number {
    let bottom = 0
    for (const layer of [0, 1, 2] as Layer[]) {
        let cursor = 0
        for (const entry of placed.filter((candidate) => candidate.node.layer === layer).sort((a, b) => a.y - b.y)) {
            entry.y = Math.max(entry.y, cursor)
            cursor = entry.y + entry.height + NODE_GAP
            bottom = Math.max(bottom, entry.y + entry.height)
        }
    }
    return bottom
}

function place(node: MapNode, y: number, heightOf: HeightOf): PlacedNode {
    return { node, x: LAYER_X[node.layer], y, width: NODE_WIDTH, height: heightOf(node) }
}

/** One connected group of nodes: dagre orders each column to keep lines from crossing and lines parents up with children. */
function layoutConnected(nodes: MapNode[], edges: MapEdge[], heightOf: HeightOf): Block {
    let placed: PlacedNode[]
    if (nodes.length <= DAGRE_LIMIT) {
        const graph = new dagre.graphlib.Graph()
        graph.setGraph({ rankdir: 'LR', nodesep: NODE_GAP, ranksep: LAYER_GAP, marginx: 0, marginy: 0 })
        graph.setDefaultEdgeLabel(() => ({}))
        for (const node of nodes) graph.setNode(node.id, { width: NODE_WIDTH, height: heightOf(node) })
        for (const edge of edges) graph.setEdge(edge.source, edge.target)
        dagre.layout(graph)
        placed = nodes.map((node) => {
            const position = graph.node(node.id)
            const entry = place(node, 0, heightOf)
            // Only the vertical position is dagre's. The column is the node's kind, always.
            entry.y = Number.isFinite(position?.y) ? position.y - entry.height / 2 : 0
            return entry
        })
    } else {
        placed = []
        for (const layer of [0, 1, 2] as Layer[]) {
            let cursor = 0
            for (const node of nodes.filter((candidate) => candidate.layer === layer)) {
                const entry = place(node, cursor, heightOf)
                cursor += entry.height + NODE_GAP
                placed.push(entry)
            }
        }
    }
    const top = Math.min(...placed.map((entry) => entry.y))
    for (const entry of placed) entry.y -= top
    return { nodes: placed, height: settleColumns(placed) }
}

/** Nodes with no lines at all, in rows: each column fills on its own, so three kinds share the height. */
function layoutLoose(nodes: MapNode[], heightOf: HeightOf): Block[] {
    const columns = ([0, 1, 2] as Layer[]).map((layer) => nodes.filter((node) => node.layer === layer))
    const blocks: Block[] = []
    for (let start = 0; start < Math.max(...columns.map((column) => column.length)); start += LOOSE_ROWS) {
        const placed: PlacedNode[] = []
        for (const column of columns) {
            let cursor = 0
            for (const node of column.slice(start, start + LOOSE_ROWS)) {
                const entry = place(node, cursor, heightOf)
                cursor += entry.height + NODE_GAP
                placed.push(entry)
            }
        }
        blocks.push({ nodes: placed, height: Math.max(...placed.map((entry) => entry.y + entry.height)) })
    }
    return blocks
}

/** Deals blocks into `count` stacks in reading order, each about as tall as the others. */
function stack(blocks: Block[], count: number): { stacks: Block[][]; height: number } {
    const total = blocks.reduce((sum, block) => sum + block.height + BLOCK_GAP, 0)
    const stacks: Block[][] = [[]]
    let used = 0
    let tallest = 0
    for (const block of blocks) {
        const current = stacks[stacks.length - 1]
        // Start the next stack when this block would take the current one further past its share than stopping short does.
        if (current.length > 0 && stacks.length < count && used + (block.height + BLOCK_GAP) / 2 > total / count) {
            stacks.push([block])
            used = block.height + BLOCK_GAP
        } else {
            current.push(block)
            used += block.height + BLOCK_GAP
        }
        tallest = Math.max(tallest, used - BLOCK_GAP)
    }
    return { stacks, height: tallest }
}

export interface LayoutOptions {
    /** Height of one line in a pod group, at a 16px root font. */
    rowHeight?: number
    /** Whether the frame has room for two stacks side by side; see `fitsTwoStacks`. */
    twoStacks?: boolean
}

const TWO_STACKS_WIDTH = 2 * BLOCK_WIDTH + STACK_GAP

/**
 * Positions every node. Each connected group of resources (an ingress, its services, their pods
 * and deployments) is laid out on its own and the groups are stacked in name order, so one
 * workload changing never reshuffles the others. Unconnected resources come last.
 *
 * @param shown how many pods each large pod group lists, by node id
 * @param scale root font size divided by 16
 */
export function layoutTopology(
    model: TopologyModel,
    shown: ReadonlyMap<string, number> = new Map(),
    scale: number = 1,
    { rowHeight = GROUP_ROW, twoStacks = true }: LayoutOptions = {},
): TopologyLayout {
    if (model.nodes.length === 0) return { nodes: [], width: 0, height: 0 }
    const heightOf: HeightOf = (node) => nodeHeight(node, shown, rowHeight)

    // Connected groups, found with a union-find over the edges.
    const parent = new Map<string, string>(model.nodes.map((node) => [node.id, node.id]))
    const find = (id: string): string => {
        let root = id
        while (parent.get(root) !== root) root = parent.get(root) as string
        let current = id
        while (current !== root) {
            const next = parent.get(current) as string
            parent.set(current, root)
            current = next
        }
        return root
    }
    for (const edge of model.edges) {
        if (parent.has(edge.source) && parent.has(edge.target)) parent.set(find(edge.source), find(edge.target))
    }

    const sorted = [...model.nodes].sort((a, b) => byName(a.name, b.name))
    const members = new Map<string, MapNode[]>()
    for (const node of sorted) {
        const root = find(node.id)
        const group = members.get(root)
        if (group) group.push(node)
        else members.set(root, [node])
    }
    const groupEdges = new Map<string, MapEdge[]>()
    for (const edge of model.edges) {
        if (!parent.has(edge.source) || !parent.has(edge.target)) continue
        const root = find(edge.source)
        groupEdges.set(root, [...(groupEdges.get(root) ?? []), edge])
    }

    // A group is named after its service or deployment: that is what people look for.
    const title = (nodes: MapNode[]) => (nodes.find((node) => node.layer === 1) ?? nodes[0]).name
    const connected = [...members.entries()].filter(([, nodes]) => nodes.length > 1).sort(([, a], [, b]) => byName(title(a), title(b)))
    const loose = [...members.values()].filter((nodes) => nodes.length === 1).map((nodes) => nodes[0])

    const blocks: Block[] = [
        ...connected.map(([root, nodes]) => layoutConnected(nodes, groupEdges.get(root) ?? [], heightOf)),
        ...layoutLoose(loose, heightOf),
    ]

    // A namespace without ingresses would open with an empty column where they belong; start at the first one in use.
    const lead = LAYER_X[Math.min(...model.nodes.map((node) => node.layer))]
    const blockWidth = BLOCK_WIDTH - lead

    // One stack or two side by side, whichever comes closer to the shape of the frame. Never more:
    // the map must still fit the frame's width at a size where names can be read.
    const options = (twoStacks ? [1, 2] : [1]).map((stacks) => {
        const result = stack(blocks, stacks)
        const width = result.stacks.length > 1 ? 2 * blockWidth + STACK_GAP : blockWidth
        return { ...result, width, fit: Math.min(TARGET_ASPECT / width, 1 / result.height) }
    })
    const best = options.reduce((chosen, option) => (option.fit > chosen.fit ? option : chosen))

    const nodes: PlacedNode[] = []
    best.stacks.forEach((column, index) => {
        let top = 0
        for (const block of column) {
            const ordered = [...block.nodes].sort((a, b) => a.node.layer - b.node.layer || a.y - b.y)
            for (const entry of ordered) {
                nodes.push({
                    node: entry.node,
                    x: (index * (blockWidth + STACK_GAP) + entry.x - lead) * scale,
                    y: (top + entry.y) * scale,
                    width: entry.width * scale,
                    height: entry.height * scale,
                })
            }
            top += block.height + BLOCK_GAP
        }
    })

    return { nodes, width: best.width * scale, height: best.height * scale }
}

/* ---------------------------------------------------------------------------------- viewport */

export interface MapViewport {
    x: number
    y: number
    zoom: number
}

/**
 * Below this the map is a picture of boxes: fine for an overview on request, not as the first
 * thing shown. At 0.75 a resource name (13px at zoom 1) is still about 10px tall.
 */
export const READABLE_ZOOM = 0.75
/** Largest zoom: names are already comfortable to read at 1. */
export const MAX_ZOOM = 1.5
const VIEW_PADDING = 24

/** True when two stacks side by side fit a frame this wide with names still readable. Otherwise one stack is read top to bottom. */
export function fitsTwoStacks(frameWidth: number, scale: number = 1): boolean {
    return frameWidth >= TWO_STACKS_WIDTH * scale * READABLE_ZOOM + 2 * VIEW_PADDING
}

/** The zoom at which the whole map fits the frame, never above 1. */
export function fitZoom(layout: TopologyLayout, width: number, height: number): number {
    if (layout.width <= 0 || layout.height <= 0 || width <= 2 * VIEW_PADDING || height <= 2 * VIEW_PADDING) return 1
    return Math.min(1, (width - 2 * VIEW_PADDING) / layout.width, (height - 2 * VIEW_PADDING) / layout.height)
}

function viewportAt(layout: TopologyLayout, width: number, height: number, zoom: number): MapViewport {
    const mapWidth = layout.width * zoom
    const mapHeight = layout.height * zoom
    return {
        zoom,
        // Centred when it fits; otherwise it starts where reading starts, at the top left.
        x: mapWidth <= width - 2 * VIEW_PADDING ? (width - mapWidth) / 2 : VIEW_PADDING,
        y: mapHeight <= height - 2 * VIEW_PADDING ? (height - mapHeight) / 2 : VIEW_PADDING,
    }
}

/** Smallest zoom. Further out a box is a speck, and a map that still does not fit is better moved through with the overview. */
export const MIN_ZOOM = 0.1

/** As far out as the map goes: all of it in the frame, unless that would take it below `MIN_ZOOM`. */
export function overviewZoom(layout: TopologyLayout, width: number, height: number): number {
    return Math.max(MIN_ZOOM, fitZoom(layout, width, height))
}

/** The whole map in the frame, or as much of it as the smallest zoom shows, from the top left. */
export function overviewViewport(layout: TopologyLayout, width: number, height: number): MapViewport {
    return viewportAt(layout, width, height, overviewZoom(layout, width, height))
}

/**
 * Where the map opens. A map that fits at a readable size is shown whole. A larger one opens at
 * the top, as wide as the frame allows, and is read by scrolling down like a page.
 */
export function initialViewport(layout: TopologyLayout, width: number, height: number): MapViewport {
    const whole = fitZoom(layout, width, height)
    if (whole >= READABLE_ZOOM || layout.width <= 0) return viewportAt(layout, width, height, whole)
    const byWidth = Math.min(1, Math.max(READABLE_ZOOM, (width - 2 * VIEW_PADDING) / layout.width))
    return viewportAt(layout, width, height, byWidth)
}

/** Text for a deployment's replica line and its tone. */
export function deploymentStatus(node: DeploymentNode): { label: string; tone: StatusTone } {
    if (node.desired === 0) return { label: 'Scaled to zero', tone: 'neutral' }
    return { label: `${node.ready}/${node.desired} ready`, tone: replicaTone(node.ready, node.desired) }
}
