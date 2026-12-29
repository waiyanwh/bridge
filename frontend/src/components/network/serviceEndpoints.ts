import type { ServiceInfo } from '@/api'
import { formatCount, formatNumber } from '@/lib/format'
import type { StatusTone } from '@/lib/status'

const ENDPOINT_NOUN = { one: 'endpoint', other: 'endpoints' }

export interface EndpointStatus {
    tone: StatusTone
    label: string
    /** What the numbers mean for someone who connects to the service. */
    hint?: string
}

/** Whether anything answers behind a service. Null when the API could not tell, or the service has no endpoints by design. */
export function endpointStatus({ endpoints, selector }: Pick<ServiceInfo, 'endpoints' | 'selector'>): EndpointStatus | null {
    if (!endpoints) return null
    const { ready, notReady } = endpoints
    const total = ready + notReady
    if (total === 0) {
        return {
            tone: 'warning',
            label: 'No endpoints',
            hint: selector
                ? 'No running pod matches the selector, so nothing answers connections to this service.'
                : 'Nothing answers connections to this service.',
        }
    }
    if (notReady === 0) return { tone: 'success', label: `${formatCount(ready, ENDPOINT_NOUN)} ready` }
    return {
        tone: ready === 0 ? 'danger' : 'warning',
        label: `${formatNumber(ready)} of ${formatCount(total, ENDPOINT_NOUN)} ready`,
        hint: ready === 0 ? 'Nothing is ready to answer connections to this service.' : undefined,
    }
}
