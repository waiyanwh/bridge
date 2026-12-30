import { request, seg } from './client'

export interface TunnelInfo {
    id: string
    namespace: string
    resourceType: string
    resourceName: string
    targetPort: number
    localPort: number
    status: 'Active' | 'Dead'
    createdAt: string
    errorMsg?: string
    url: string
    /** Kubernetes context the tunnel was opened against. Tunnels outlive context switches. */
    context?: string
}

export interface TunnelsResponse {
    tunnels: TunnelInfo[]
    count: number
}

export interface CreateTunnelRequest {
    namespace: string
    resourceType: 'pod' | 'service'
    resourceName: string
    targetPort: number
    localPort?: number
}

/** Tunnels belong to the Bridge process, not to one cluster, so the context guard is skipped when listing or closing them. */
export function fetchTunnels(signal?: AbortSignal): Promise<TunnelsResponse> {
    return request('/tunnels', { signal, skipContext: true, fallback: "Couldn't load port forwards." })
}

export function createTunnel(req: CreateTunnelRequest): Promise<TunnelInfo> {
    return request('/tunnels', { method: 'POST', body: req, fallback: "Couldn't start the port forward." })
}

export function deleteTunnel(id: string): Promise<void> {
    return request(`/tunnels/${seg(id)}`, { method: 'DELETE', skipContext: true, fallback: "Couldn't stop the port forward." })
}
