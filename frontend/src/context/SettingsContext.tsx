import React, { createContext, useContext, useState, useEffect } from 'react'

interface SettingsContextType {
    refreshInterval: number
    setRefreshInterval: (interval: number) => void
    showSystemNamespaces: boolean
    setShowSystemNamespaces: (show: boolean) => void
    tableDensity: 'compact' | 'normal'
    setTableDensity: (density: 'compact' | 'normal') => void
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined)

const DEFAULT_REFRESH_INTERVAL = 10000

/** A missing or unusable value means the default; a stored 0 means the user turned auto-refresh off. */
export function parseRefreshInterval(saved: string | null): number {
    if (saved === null || saved.trim() === '') return DEFAULT_REFRESH_INTERVAL
    const value = Number(saved)
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_REFRESH_INTERVAL
}

// Storage can throw (private windows, blocked site data); settings then last for this page only.
function readSetting(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function writeSetting(key: string, value: string) {
    try {
        localStorage.setItem(key, value)
    } catch {
        // Not persisted.
    }
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
    const [refreshInterval, setRefreshIntervalState] = useState(() => parseRefreshInterval(readSetting('bridge_refreshInterval')))

    const [showSystemNamespaces, setShowSystemNamespacesState] = useState(() => {
        const saved = readSetting('bridge_showSystemNamespaces')
        return saved === 'true'
    })

    const [tableDensity, setTableDensityState] = useState<'compact' | 'normal'>(() => {
        const saved = readSetting('bridge_tableDensity')
        return (saved === 'compact' || saved === 'normal') ? saved : 'normal'
    })

    // Auto-save effects
    useEffect(() => {
        writeSetting('bridge_refreshInterval', refreshInterval.toString())
    }, [refreshInterval])

    useEffect(() => {
        writeSetting('bridge_showSystemNamespaces', showSystemNamespaces.toString())
    }, [showSystemNamespaces])

    useEffect(() => {
        writeSetting('bridge_tableDensity', tableDensity.toString())
    }, [tableDensity])

    useEffect(() => {
        document.documentElement.dataset.tableDensity = tableDensity
    }, [tableDensity])

    // Wrappers to update state
    const setRefreshInterval = (val: number) => setRefreshIntervalState(val)
    const setShowSystemNamespaces = (val: boolean) => setShowSystemNamespacesState(val)
    const setTableDensity = (val: 'compact' | 'normal') => setTableDensityState(val)

    return (
        <SettingsContext.Provider value={{
            refreshInterval,
            setRefreshInterval,
            showSystemNamespaces,
            setShowSystemNamespaces,
            tableDensity,
            setTableDensity,
        }}>
            {children}
        </SettingsContext.Provider>
    )
}

export function useSettings() {
    const context = useContext(SettingsContext)
    if (context === undefined) {
        throw new Error('useSettings must be used within a SettingsProvider')
    }
    return context
}
