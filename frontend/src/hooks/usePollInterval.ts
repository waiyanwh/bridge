import { useSettings } from '@/context/SettingsContext'

/**
 * Auto-refresh interval chosen in Settings, or `false` when the user turned it off.
 * TanStack Query already pauses interval refetching while the tab is hidden.
 */
export function usePollInterval(): number | false {
    const { refreshInterval } = useSettings()
    return refreshInterval > 0 ? refreshInterval : false
}
