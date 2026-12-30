import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface UIStore {
    isSidebarExpanded: boolean
    /** Open state of sidebar groups by label. A missing entry means "use the default". */
    navGroups: Record<string, boolean>
    isMobileNavOpen: boolean
    isCommandPaletteOpen: boolean
    toggleSidebar: () => void
    setSidebarExpanded: (expanded: boolean) => void
    setNavGroupOpen: (group: string, open: boolean) => void
    setMobileNavOpen: (open: boolean) => void
    setCommandPaletteOpen: (open: boolean) => void
}

export const useUIStore = create<UIStore>()(
    persist(
        (set) => ({
            isSidebarExpanded: true,
            navGroups: {},
            isMobileNavOpen: false,
            isCommandPaletteOpen: false,
            toggleSidebar: () => set((state) => ({ isSidebarExpanded: !state.isSidebarExpanded })),
            setSidebarExpanded: (expanded) => set({ isSidebarExpanded: expanded }),
            setNavGroupOpen: (group, open) => set((state) => ({ navGroups: { ...state.navGroups, [group]: open } })),
            setMobileNavOpen: (open) => set({ isMobileNavOpen: open }),
            setCommandPaletteOpen: (open) => set({ isCommandPaletteOpen: open }),
        }),
        {
            name: 'k8s-ui-storage',
            version: 2,
            // v1 defaulted to the icon-only rail; start existing installs on the labelled sidebar once.
            migrate: (persisted, version) =>
                version < 2
                    ? { isSidebarExpanded: true, navGroups: {} }
                    : (persisted as Pick<UIStore, 'isSidebarExpanded' | 'navGroups'>),
            partialize: (state) => ({ isSidebarExpanded: state.isSidebarExpanded, navGroups: state.navGroups }),
        },
    ),
)
