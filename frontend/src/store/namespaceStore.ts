import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface NamespaceStore {
    /** Namespace the user last chose, per Kubernetes context. A namespace only means something inside its own cluster. */
    namespaceByContext: Record<string, string>
    setNamespace: (context: string, namespace: string) => void
}

export const useNamespaceStore = create<NamespaceStore>()(
    persist(
        (set) => ({
            namespaceByContext: {},
            setNamespace: (context, namespace) =>
                set((state) => ({ namespaceByContext: { ...state.namespaceByContext, [context]: namespace } })),
        }),
        {
            name: 'k8s-namespace-storage',
            version: 2,
            // v1 stored one namespace for every cluster; it cannot be attributed to a context, so it is dropped.
            migrate: (persisted, version) =>
                version < 2 ? { namespaceByContext: {} } : (persisted as Pick<NamespaceStore, 'namespaceByContext'>),
        },
    ),
)
