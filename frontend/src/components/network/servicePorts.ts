import type { ServicePortInfo } from '@/api'

/**
 * The ports a port forward can target: each TCP port once, in the order the service declares
 * them. Port forwarding carries TCP only, so UDP and SCTP ports are left out.
 */
export function forwardablePorts(ports: ServicePortInfo[] | undefined | null): number[] {
    return [...new Set((ports ?? []).filter((port) => port.protocol === 'TCP').map((port) => port.port))]
}
