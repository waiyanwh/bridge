import type { StatusTone } from '@/lib/status'
import type { NodeCondition, NodeInfo, NodeTaint } from '@/types'

/*
 * What the node list and the node sheet both derive from a node, kept in one place so the two
 * can never disagree about a node's status or roles.
 */

const ROLE_LABEL_PREFIX = 'node-role.kubernetes.io/'
const LEGACY_ROLE_LABEL = 'kubernetes.io/role'

/** `Ready`, `NotReady`, or `Ready, cordoned`: what kubectl prints as `Ready,SchedulingDisabled`, short enough for a column. */
export function nodeStatus(node: NodeInfo): { label: string; tone: StatusTone } {
    const cordoned = node.unschedulable
    const base = node.status || 'Unknown'
    const tone: StatusTone = base === 'Ready' ? (cordoned ? 'warning' : 'success') : base === 'NotReady' ? 'danger' : 'warning'
    return { label: cordoned ? `${base}, cordoned` : base, tone }
}

/** Every role the node's labels name. The API's single `role` is the fallback for nodes without role labels. */
export function nodeRoles(node: NodeInfo): string[] {
    const roles = new Set<string>()
    for (const [key, value] of Object.entries(node.labels ?? {})) {
        if (key.startsWith(ROLE_LABEL_PREFIX) && key.length > ROLE_LABEL_PREFIX.length) roles.add(key.slice(ROLE_LABEL_PREFIX.length))
        else if (key === LEGACY_ROLE_LABEL && value) roles.add(value)
    }
    if (roles.size === 0 && node.role) roles.add(node.role)
    return [...roles].sort()
}

/** A taint in kubectl notation: `key=value:Effect`, or `key:Effect` when it has no value. */
export function taintText(taint: NodeTaint): string {
    return `${taint.key}${taint.value ? `=${taint.value}` : ''}:${taint.effect}`
}

/**
 * Tone of one node condition. `Ready` is good when true, and so are the conditions add-ons model
 * on it (`NetworkingReady`, `StorageReady` on EKS). Every other condition (memory, disk and PID
 * pressure, network unavailable) describes a problem and is good when false.
 */
export function conditionTone(condition: NodeCondition): StatusTone {
    if (condition.status !== 'True' && condition.status !== 'False') return 'warning'
    const isTrue = condition.status === 'True'
    const goodWhenTrue = condition.type.endsWith('Ready') && !condition.type.endsWith('NotReady')
    return isTrue === goodWhenTrue ? 'success' : 'danger'
}

const decimal = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const oneDecimal = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })

/** Millicores as cores: `3920` → `3.92`. */
export function formatCores(millicores: number): string {
    return decimal.format(millicores / 1000)
}

const GIB = 1024 ** 3
const MIB = 1024 ** 2

/** Bytes in the binary units Kubernetes uses: `16393469952` → `15.3 GiB`. */
export function formatMemory(bytes: number): string {
    return bytes >= GIB ? `${oneDecimal.format(bytes / GIB)} GiB` : `${oneDecimal.format(bytes / MIB)} MiB`
}

/** Share of the node's pod slots that are taken, 0 to 100, or `null` when its pods or its pod capacity are not known. */
export function podUsagePercent(node: NodeInfo): number | null {
    if (node.podCount === undefined || node.podsAllocatable <= 0) return null
    return Math.min(100, Math.round((node.podCount / node.podsAllocatable) * 100))
}

export interface NodeUsage {
    /** "1.5 of 4 cores in use". */
    text: string
    /** Share of the capacity. */
    percent: number
}

/** Measured CPU usage, or `null` when the metrics API has no figure for the node. */
export function cpuUsage(node: NodeInfo): NodeUsage | null {
    if (node.cpuUsage === undefined || node.cpuUsagePercent === undefined) return null
    return { text: `${formatCores(node.cpuUsage)} of ${formatCores(node.cpuCapacity)} cores in use`, percent: node.cpuUsagePercent }
}

/** Measured memory usage, or `null` when the metrics API has no figure for the node. */
export function memoryUsage(node: NodeInfo): NodeUsage | null {
    if (node.memoryUsage === undefined || node.memoryUsagePercent === undefined) return null
    return { text: `${formatMemory(node.memoryUsage)} of ${formatMemory(node.memoryCapacity)} in use`, percent: node.memoryUsagePercent }
}
