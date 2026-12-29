import { describe, expect, it } from 'vitest'
import { replaceEqualDeep } from '@tanstack/react-query'
import type { TopologyData, TopologyEdge, TopologyNode } from '@/api'
import {
    buildTopologyModel,
    filterTopologyModel,
    fitsTwoStacks,
    GROUP_ROW,
    GROUP_ROW_TOUCH,
    initialViewport,
    layoutTopology,
    overviewViewport,
    podGroupView,
    READABLE_ZOOM,
    unavailableNotice,
    type PodGroupNode,
} from './model'

const node = (type: string, name: string, data: Record<string, unknown> = {}): TopologyNode => ({
    id: `${type}-${name}`,
    type,
    position: { x: 0, y: 0 },
    data: { name, label: name, ...data },
})
const edge = (source: string, target: string): TopologyEdge => ({ id: `${source}-to-${target}`, source, target })

/** An answer in which every kind could be listed. */
const complete = (nodes: TopologyNode[], edges: TopologyEdge[] = []): TopologyData => ({ nodes, edges, unavailable: [], forbidden: [] })

const shop: TopologyData = {
    unavailable: [],
    forbidden: [],
    nodes: [
        node('ingress', 'shop', { hosts: ['shop.example.com'] }),
        node('service', 'web', { type: 'ClusterIP', ports: ['80/TCP'], selector: { app: 'web' } }),
        node('service', 'orphan', { type: 'ClusterIP', ports: [], selector: { app: 'nothing' } }),
        node('deployment', 'web', { readyCount: 1, desiredCount: 2 }),
        node('pod', 'web-1', { status: 'Running' }),
        node('pod', 'web-2', { status: 'CrashLoopBackOff' }),
        node('pod', 'job-1', { status: 'Succeeded' }),
    ],
    edges: [
        edge('ingress-shop', 'service-web'),
        edge('ingress-shop', 'service-web'),
        edge('ingress-shop', 'service-gone'),
        edge('service-web', 'pod-web-1'),
        edge('service-web', 'pod-web-2'),
        edge('deployment-web', 'pod-web-1'),
        edge('deployment-web', 'pod-web-2'),
        edge('deployment-web', 'pod-deleted'),
    ],
}

function overlaps(layout: ReturnType<typeof layoutTopology>): number {
    let found = 0
    for (let i = 0; i < layout.nodes.length; i += 1) {
        for (let j = i + 1; j < layout.nodes.length; j += 1) {
            const a = layout.nodes[i]
            const b = layout.nodes[j]
            if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) found += 1
        }
    }
    return found
}

describe('buildTopologyModel', () => {
    const model = buildTopologyModel(shop)

    it('draws pods with the same parents as one node, unhealthy first', () => {
        const groups = model.nodes.filter((entry): entry is PodGroupNode => entry.type === 'pods')
        expect(groups.map((group) => group.pods.map((pod) => pod.name))).toEqual([['web-2', 'web-1'], ['job-1']])
        expect(groups.map((group) => group.hasParents)).toEqual([true, false])
    })

    it('merges repeated edges and drops edges to pods that are not there', () => {
        expect(model.edges.map((entry) => `${entry.source} ${entry.relation} ${entry.target}`).sort()).toEqual([
            'deployment-web owns pods:deployment-web|service-web',
            'ingress-shop routes service-gone',
            'ingress-shop routes service-web',
            'service-web routes pods:deployment-web|service-web',
        ])
    })

    it('keeps a service an ingress points at even when it does not exist', () => {
        const gone = model.nodes.find((entry) => entry.id === 'service-gone')
        expect(gone).toMatchObject({ type: 'service', name: 'gone', missing: true })
        expect(model.edges.find((entry) => entry.target === 'service-gone')?.broken).toBe(true)
        expect(model.counts).toEqual({ ingress: 1, service: 2, deployment: 1, pod: 3 })
    })

    it('counts the pods a service selects', () => {
        expect(model.nodes.find((entry) => entry.id === 'service-web')).toMatchObject({ podCount: 2 })
        expect(model.nodes.find((entry) => entry.id === 'service-orphan')).toMatchObject({ podCount: 0, hasSelector: true })
    })

    it('is the same model when only the order of the edges and the ages changed, so the map is not laid out again', () => {
        const [ingressEdges, podEdges] = [shop.edges.slice(0, 3), shop.edges.slice(3)]
        const again = complete(
            shop.nodes.map((entry) => ({ ...entry, data: { ...entry.data, age: '9m' } })),
            [...ingressEdges, ...podEdges.reverse()],
        )
        expect(replaceEqualDeep(model, buildTopologyModel(again))).toBe(model)
    })

    it('survives nodes without data', () => {
        const broken = complete([{ id: 'x', type: 'pod', position: { x: 0, y: 0 }, data: {} }])
        expect(buildTopologyModel(broken).nodes).toEqual([])
    })
})

describe('kinds that could not be listed', () => {
    const without = (type: string, unavailable: string[], forbidden = unavailable): TopologyData => ({
        nodes: shop.nodes.filter((entry) => entry.type !== type),
        edges: shop.edges,
        unavailable,
        forbidden,
    })

    it('does not call a service missing when services could not be listed', () => {
        const model = buildTopologyModel(without('service', ['services']))
        expect(model.nodes.find((entry) => entry.id === 'service-gone')).toMatchObject({ missing: false, unverified: true })
        expect(model.edges.some((entry) => entry.broken)).toBe(false)
        expect(model.unavailable).toEqual(['service'])
    })

    it('does not say that a service selects no pods when pods could not be listed', () => {
        const model = buildTopologyModel(without('pod', ['pods']))
        expect(model.nodes.find((entry) => entry.id === 'service-orphan')).toMatchObject({ podCount: null })
        expect(model.nodes.find((entry) => entry.id === 'service-gone')).toMatchObject({ missing: true, unverified: false })
    })

    it('does not say that pods have no owner when ReplicaSets could not be listed', () => {
        const known = (data: TopologyData) => buildTopologyModel(data).nodes.filter((entry) => entry.type === 'pods').every((entry) => entry.parentsKnown)
        expect(known(shop)).toBe(true)
        expect(known({ ...shop, unavailable: ['replicaSets'] })).toBe(false)
    })

    it('keeps the model when the same kinds are missing again', () => {
        const model = buildTopologyModel(without('service', ['services']))
        expect(replaceEqualDeep(model, buildTopologyModel(without('service', ['services'])))).toBe(model)
    })

    it('says what is missing and whether access is the reason', () => {
        expect(unavailableNotice(shop)).toBe('')
        expect(unavailableNotice(without('pod', ['services', 'deployments', 'pods']))).toBe(
            'Your access does not include listing services, deployments and pods in this namespace, so the map leaves them out, except for services that an ingress routes to.',
        )
        expect(unavailableNotice({ ...without('service', ['services']), edges: [] })).toMatch(/so the map leaves them out\.$/)
        expect(unavailableNotice(without('pod', ['pods', 'replicaSets'], []))).toBe('Bridge could not list pods this time, so the map leaves them out.')
        expect(unavailableNotice({ ...shop, unavailable: ['replicaSets'], forbidden: ['replicaSets'] })).toMatch(/which deployment owns which pod: your access/)
    })
})

describe('filterTopologyModel', () => {
    const model = buildTopologyModel(shop)

    it('keeps what a match is connected to, up and down', () => {
        const ids = filterTopologyModel(model, 'WEB-2').nodes.map((entry) => entry.id).sort()
        expect(ids).toEqual(['deployment-web', 'ingress-shop', 'pods:deployment-web|service-web', 'service-web'])
    })

    it('returns the model itself for an empty search', () => {
        expect(filterTopologyModel(model, '  ')).toBe(model)
    })
})

describe('podGroupView', () => {
    const pods = Array.from({ length: 120 }, (_, index) => node('pod', `load-${index}`, { status: index % 10 === 0 ? 'Pending' : 'Running' }))
    const group = buildTopologyModel(complete(pods)).nodes[0] as PodGroupNode

    it('summarises a large group until it is opened', () => {
        const closed = podGroupView(group)
        expect(closed.pods).toEqual([])
        expect(closed.summary.map((entry) => `${entry.count} ${entry.status}`)).toEqual(['12 Pending', '108 Running'])
        expect(closed.rows).toBe(3)
    })

    it('lists pods in pages once opened', () => {
        const open = podGroupView(group, 50)
        expect(open.pods).toHaveLength(50)
        expect(open.remaining).toBe(70)
        expect(open.rows).toBe(52)
    })
})

describe('layoutTopology', () => {
    it('keeps every kind in its own column without overlaps', () => {
        const layout = layoutTopology(buildTopologyModel(shop))
        expect(overlaps(layout)).toBe(0)
        const columns = new Map<string, Set<number>>()
        for (const entry of layout.nodes) {
            const kind = entry.node.type === 'deployment' ? 'service' : entry.node.type
            columns.set(kind, (columns.get(kind) ?? new Set()).add(entry.x % (3 * 264 + 2 * 96 + 120)))
        }
        expect([...columns.values()].every((xs) => xs.size === 1)).toBe(true)
    })

    it('leaves no empty column in front when the namespace has no ingress', () => {
        const layout = layoutTopology(buildTopologyModel(complete(
            [node('service', 'web', { selector: { app: 'web' } }), node('pod', 'web-0', { status: 'Running' })],
            [edge('service-web', 'pod-web-0')],
        )))
        expect(Math.min(...layout.nodes.map((entry) => entry.x))).toBe(0)
        expect(Math.max(...layout.nodes.map((entry) => entry.x + entry.width))).toBe(layout.width)
    })

    it('lays out a namespace with thousands of pods quickly and without overlaps', () => {
        const nodes: TopologyNode[] = [node('service', 'all', { selector: { part: 'load' } })]
        const edges: TopologyEdge[] = []
        for (let d = 0; d < 150; d += 1) {
            nodes.push(node('deployment', `shard-${d}`, { readyCount: 10, desiredCount: 12 }))
            for (let p = 0; p < 12; p += 1) {
                nodes.push(node('pod', `shard-${d}-${p}`, { status: 'Running' }))
                edges.push(edge('service-all', `pod-shard-${d}-${p}`), edge(`deployment-shard-${d}`, `pod-shard-${d}-${p}`))
            }
        }
        const started = performance.now()
        const model = buildTopologyModel(complete(nodes, edges))
        const layout = layoutTopology(model)
        expect(performance.now() - started).toBeLessThan(2000)
        expect(model.nodes).toHaveLength(301)
        expect(overlaps(layout)).toBe(0)
    })

    it('reserves taller rows for touch screens', () => {
        const model = buildTopologyModel(shop)
        const heights = (rowHeight: number) => layoutTopology(model, new Map(), 1, { rowHeight }).nodes
            .filter((entry) => entry.node.type === 'pods' && entry.node.pods.length === 2)
            .map((entry) => entry.height)
        expect(heights(GROUP_ROW_TOUCH)[0] - heights(GROUP_ROW)[0]).toBe(2 * (GROUP_ROW_TOUCH - GROUP_ROW))
        expect(overlaps(layoutTopology(model, new Map(), 1, { rowHeight: GROUP_ROW_TOUCH }))).toBe(0)
    })

    it('uses two stacks only where the frame has room for them', () => {
        const nodes = Array.from({ length: 12 }, (_, index) => [
            node('service', `app-${index}`, { selector: { app: `app-${index}` } }),
            node('pod', `app-${index}-0`, { status: 'Running' }),
        ]).flat()
        const edges = Array.from({ length: 12 }, (_, index) => edge(`service-app-${index}`, `pod-app-${index}-0`))
        const model = buildTopologyModel(complete(nodes, edges))
        const wide = layoutTopology(model)
        const narrow = layoutTopology(model, new Map(), 1, { twoStacks: false })
        expect(wide.width).toBeGreaterThan(narrow.width)
        expect(overlaps(narrow)).toBe(0)
        expect(fitsTwoStacks(1100)).toBe(false)
        expect(fitsTwoStacks(1700)).toBe(true)
        // The promise behind the threshold: what opens in a wide frame shows both stacks at a readable size.
        expect(initialViewport(wide, 1700, 600).zoom * wide.width).toBeLessThanOrEqual(1700)
    })

    it('scales with the root font size', () => {
        const model = buildTopologyModel(shop)
        const base = layoutTopology(model)
        const large = layoutTopology(model, new Map(), 1.25)
        expect(large.width).toBeCloseTo(base.width * 1.25)
        expect(large.nodes[0].height).toBeCloseTo(base.nodes[0].height * 1.25)
    })
})

describe('viewports', () => {
    it('shows a small map whole and centred, never enlarged', () => {
        const view = initialViewport({ nodes: [], width: 400, height: 200 }, 1000, 600)
        expect(view).toEqual({ zoom: 1, x: 300, y: 200 })
    })

    it('opens a tall map at the top at a readable size, and can still show all of it on request', () => {
        const tall = { nodes: [], width: 984, height: 9000 }
        const first = initialViewport(tall, 1100, 600)
        expect(first.zoom).toBe(1)
        expect(first.y).toBe(24)
        expect(overviewViewport(tall, 1100, 600).zoom).toBeLessThan(READABLE_ZOOM)
    })
})
