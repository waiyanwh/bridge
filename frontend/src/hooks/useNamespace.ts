import { useCallback } from 'react'
import { fetchNamespaces, type NamespacesResponse } from '@/api'
import { useCluster } from '@/context/ClusterContext'
import { useNamespaceStore } from '@/store'
import { useClusterQuery } from './useClusterQuery'

/** Sentinel the API and the UI use for "every namespace". */
export const ALL_NAMESPACES = 'all'

export function useNamespaces() {
    return useClusterQuery<NamespacesResponse>({
        queryKey: ['namespaces'],
        queryFn: fetchNamespaces,
        staleTime: 60_000,
        poll: 60_000,
    })
}

export interface ActiveNamespace {
    /** Namespace name, or {@link ALL_NAMESPACES}. */
    namespace: string
    isAll: boolean
    /** Value for list endpoints: `''` means every namespace. */
    apiNamespace: string
    /** Text for sentences, e.g. "all namespaces" or the namespace name. */
    label: string
    /** Ends a sentence about what is listed: "across all namespaces" or "in payments". */
    scope: string
    setNamespace: (namespace: string) => void
}

/**
 * Namespace selection for the connected cluster. It is remembered per context and falls back to
 * the kubeconfig's namespace for that context (or `default`) when the stored one no longer exists.
 */
export function useActiveNamespace(): ActiveNamespace {
    const { context, contexts } = useCluster()
    const stored = useNamespaceStore((state) => (context ? state.namespaceByContext[context] : undefined))
    const store = useNamespaceStore((state) => state.setNamespace)
    const { data } = useNamespaces()

    const configured = contexts.find((entry) => entry.name === context)?.namespace || 'default'
    let namespace = stored ?? configured

    // Only validate against a list we actually have: a namespace-scoped user cannot list namespaces at all.
    const known = data?.namespaces
    if (known && known.length > 0 && namespace !== ALL_NAMESPACES && !known.includes(namespace)) {
        namespace = known.includes(configured) ? configured : known.includes('default') ? 'default' : ALL_NAMESPACES
    }

    const setNamespace = useCallback(
        (next: string) => {
            if (context) store(context, next)
        },
        [context, store],
    )

    const isAll = namespace === ALL_NAMESPACES
    return {
        namespace,
        isAll,
        apiNamespace: isAll ? '' : namespace,
        label: isAll ? 'all namespaces' : namespace,
        scope: isAll ? 'across all namespaces' : `in ${namespace}`,
        setNamespace,
    }
}
