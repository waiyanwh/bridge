import type { QuotaResource } from '@/api'
import { formatBytes } from '@/components/config/bytes'
import { formatNumber } from '@/lib/format'
import { usageTone, type StatusTone } from '@/lib/status'

export interface QuotaUsage {
    /** The key in the quota. */
    name: string
    label: string
    used: string
    hard: string
    percent: number
    noneAllowed: boolean
    /** Nothing counts towards the limit now. */
    noneUsed: boolean
    /** The cluster has not counted the usage yet. */
    uncounted: boolean
}

export interface QuotaUsageGroup {
    title: string
    usages: QuotaUsage[]
}

const GROUPS: { group: QuotaResource['group']; title: string }[] = [
    { group: 'compute', title: 'Compute' },
    { group: 'storage', title: 'Storage' },
    { group: 'objects', title: 'Objects' },
]

/** Keys whose plain wording is better than the key itself. */
const LABELS: Record<string, string> = {
    cpu: 'CPU requests',
    'requests.cpu': 'CPU requests',
    'limits.cpu': 'CPU limits',
    memory: 'Memory requests',
    'requests.memory': 'Memory requests',
    'limits.memory': 'Memory limits',
    'requests.storage': 'Storage requests',
    'ephemeral-storage': 'Ephemeral storage requests',
    'requests.ephemeral-storage': 'Ephemeral storage requests',
    'limits.ephemeral-storage': 'Ephemeral storage limits',
    pods: 'Pods',
    services: 'Services',
    'services.loadbalancers': 'Load balancers',
    'services.nodeports': 'Node ports',
    configmaps: 'Config maps',
    secrets: 'Secrets',
    persistentvolumeclaims: 'Volume claims',
    replicationcontrollers: 'Replication controllers',
    resourcequotas: 'Resource quotas',
}

const STORAGE_CLASS_SUFFIX = '.storageclass.storage.k8s.io/'

/** `requests.cpu` → `CPU requests`, `count/jobs.batch` → `jobs.batch`. Unknown keys stay as they are. */
export function quotaLabel(name: string): string {
    if (Object.prototype.hasOwnProperty.call(LABELS, name)) return LABELS[name]
    const at = name.indexOf(STORAGE_CLASS_SUFFIX)
    if (at > 0) {
        const key = name.slice(at + STORAGE_CLASS_SUFFIX.length)
        return `${name.slice(0, at)}: ${key === 'requests.storage' ? 'storage' : key === 'persistentvolumeclaims' ? 'volume claims' : key}`
    }
    return name.startsWith('count/') ? name.slice('count/'.length) : name
}

/** `250` → `250m`, `4250` → `4.25 cores`. Below one core Kubernetes users read millicores. */
function formatCpu(millicores: number): string {
    if (millicores === 0) return '0'
    if (millicores < 1000) return `${millicores}m`
    return `${formatNumber(millicores / 1000)} ${millicores === 1000 ? 'core' : 'cores'}`
}

export function formatQuotaValue(value: number, unit: QuotaResource['unit']): string {
    if (unit === 'cpu') return formatCpu(value)
    if (unit === 'bytes') return value === 0 ? '0' : formatBytes(value)
    return formatNumber(value)
}

/** Everything a quota limits, grouped, without the groups it does not touch. */
export function usageGroups(resources: QuotaResource[]): QuotaUsageGroup[] {
    return GROUPS.map(({ group, title }) => ({
        title,
        usages: resources
            .filter((resource) => resource.group === group)
            .map((resource) => ({
                name: resource.name,
                label: quotaLabel(resource.name),
                used: formatQuotaValue(resource.usedValue, resource.unit),
                hard: formatQuotaValue(resource.hardValue, resource.unit),
                // The API has nothing to divide by when the limit is 0.
                percent: resource.hardValue === 0 ? 100 : resource.percent,
                noneAllowed: resource.hardValue === 0,
                noneUsed: resource.usedValue === 0,
                uncounted: resource.used === '',
            }))
            .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
    })).filter(({ usages }) => usages.length > 0)
}

/** How full a limit is, in words and as a tone. 99.6% reads as 99: it is only 100% when nothing is left. */
export function describeUsage({ percent, noneAllowed, noneUsed, uncounted }: QuotaUsage): { tone: StatusTone; text: string } {
    const tone = usageTone(percent)
    // A limit of 0 that nothing uses is a policy doing its job, not a quota that ran out.
    if (noneAllowed) return { tone: noneUsed ? 'neutral' : tone, text: 'None allowed' }
    if (uncounted) return { tone: 'neutral', text: 'Not counted yet' }
    const whole = percent < 100 ? Math.floor(percent) : Math.round(percent)
    const note = percent >= 100 ? ', nothing left' : tone === 'danger' ? ', almost full' : ''
    return { tone, text: `${whole}% used${note}` }
}
