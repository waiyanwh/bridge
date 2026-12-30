import type { ConnectionResult } from '@/api'

/** A role mapping that was stored, or removed when there is no `roleName`. */
export interface MappingChange {
    contextName: string
    clusterTitle: string
    roleName?: string
}

export interface MappingChangeNotice {
    tone: 'success' | 'warning'
    title: string
    description: string
}

/** What to tell the user after a mapping changed. The change itself is always kept; only reconnecting can fail. */
export function describeMappingChange({ clusterTitle, roleName }: MappingChange, result: ConnectionResult): MappingChangeNotice {
    const done = roleName ? 'Role mapped' : 'Mapping removed'
    const identity = roleName ?? 'the kubeconfig credentials'
    switch (result.connection) {
        case 'reconnected':
            // The cluster has not been asked yet, so this does not claim that it accepts the identity.
            return { tone: 'success', title: done, description: `Bridge now uses ${identity} for ${clusterTitle}.` }
        case 'unchanged':
            return { tone: 'success', title: done, description: `Bridge uses ${identity} for ${clusterTitle} when you switch to it.` }
        case 'failed':
            return {
                tone: 'warning',
                title: `${done}, but Bridge couldn't reconnect`,
                description: `Bridge keeps its previous connection to ${clusterTitle} for now. ${result.reconnectError ?? ''}`.trim(),
            }
    }
}
