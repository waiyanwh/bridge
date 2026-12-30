/** The one status vocabulary used by dots, badges and gauges. */
export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const HEALTHY = new Set([
    'running', 'succeeded', 'completed', 'ready', 'active', 'bound', 'available', 'healthy', 'deployed', 'true', 'normal',
])
const TRANSITIONAL = new Set([
    'pending', 'terminating', 'containercreating', 'podinitializing', 'released', 'unknown', 'degraded',
    'pending-install', 'pending-upgrade', 'pending-rollback', 'uninstalling', 'superseded', 'schedulingdisabled',
])
const FAILED = new Set([
    'failed', 'error', 'crashloopbackoff', 'imagepullbackoff', 'errimagepull', 'oomkilled', 'evicted', 'lost',
    'notready', 'createcontainerconfigerror', 'invalidimagename', 'dead',
])

/** Tone for a Kubernetes phase or status word (`Running`, `Pending`, `CrashLoopBackOff`, `Bound`, …). */
export function phaseTone(status: string | undefined): StatusTone {
    const value = (status ?? '').trim().toLowerCase()
    if (!value) return 'neutral'
    if (HEALTHY.has(value)) return 'success'
    if (FAILED.has(value) || value.includes('error') || value.includes('backoff') || value.includes('fail')) return 'danger'
    if (TRANSITIONAL.has(value) || value.startsWith('init:') || value.includes('init')) return 'warning'
    return 'neutral'
}

export const podStatusTone = phaseTone

/** Tone for a workload from its ready and desired replica counts. */
export function replicaTone(ready: number, desired: number): StatusTone {
    if (desired === 0) return 'neutral'
    if (ready >= desired) return 'success'
    return ready === 0 ? 'danger' : 'warning'
}

/** Tone for a usage percentage: warning from 80%, danger from 90%. */
export function usageTone(percentage: number): StatusTone {
    if (percentage >= 90) return 'danger'
    if (percentage >= 80) return 'warning'
    return 'success'
}

export function eventTone(type: string | undefined): StatusTone {
    return (type ?? '').toLowerCase() === 'warning' ? 'warning' : 'neutral'
}
