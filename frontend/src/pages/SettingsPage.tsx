import { Monitor, Moon, Sun } from 'lucide-react'
import { AboutBridge } from '@/components/settings/AboutBridge'
import { ProtectedContexts } from '@/components/settings/ProtectedContexts'
import { SegmentedControl, type SegmentedOption } from '@/components/settings/SegmentedControl'
import { SettingRow, SettingsSection } from '@/components/settings/SettingsSection'
import { PageHeader } from '@/components/ui/page-header'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useSettings } from '@/context/SettingsContext'
import { useTheme, type Theme } from '@/context/ThemeContext'

const THEMES: ReadonlyArray<SegmentedOption<Theme>> = [
    { value: 'system', label: 'System', icon: Monitor },
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
]

type Density = 'normal' | 'compact'

const DENSITIES: ReadonlyArray<SegmentedOption<Density>> = [
    { value: 'normal', label: 'Normal' },
    { value: 'compact', label: 'Compact' },
]

const REFRESH_INTERVALS: ReadonlyArray<{ value: number; label: string }> = [
    { value: 0, label: 'Off' },
    { value: 5000, label: 'Every 5 seconds' },
    { value: 10000, label: 'Every 10 seconds' },
    { value: 30000, label: 'Every 30 seconds' },
    { value: 60000, label: 'Every minute' },
]

/** Label for an interval that was stored by another version of Bridge and is not one of the choices. */
function customIntervalLabel(milliseconds: number): string {
    const seconds = Math.round(milliseconds / 100) / 10
    return `Every ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`
}

export function SettingsPage() {
    const {
        refreshInterval,
        setRefreshInterval,
        showSystemNamespaces,
        setShowSystemNamespaces,
        tableDensity,
        setTableDensity,
    } = useSettings()
    const { theme, setTheme } = useTheme()
    const intervalIsListed = REFRESH_INTERVALS.some((option) => option.value === refreshInterval)

    return (
        <div className="max-w-3xl">
            <PageHeader title="Settings" description="Saved on this computer. Changes apply immediately." />

            <div className="grid gap-4">
                <SettingsSection title="Appearance">
                    <SettingRow group label="Theme" description="System follows the light or dark setting of your operating system.">
                        {({ labelId, descriptionId }) => (
                            <SegmentedControl value={theme} onChange={setTheme} options={THEMES} labelledBy={labelId} describedBy={descriptionId} />
                        )}
                    </SettingRow>
                    <SettingRow group label="Table density" description="Compact makes table rows shorter, so more of them fit on the screen.">
                        {({ labelId, descriptionId }) => (
                            <SegmentedControl value={tableDensity} onChange={setTableDensity} options={DENSITIES} labelledBy={labelId} describedBy={descriptionId} />
                        )}
                    </SettingRow>
                </SettingsSection>

                <SettingsSection title="Data">
                    <SettingRow
                        label="Refresh interval"
                        description="How often lists and the overview reload on their own while the window is visible. When it is off, they reload when you open a page, come back to the window or press Refresh."
                    >
                        {({ controlId, descriptionId }) => (
                            <Select value={String(refreshInterval)} onValueChange={(value) => setRefreshInterval(Number(value))}>
                                <SelectTrigger id={controlId} aria-describedby={descriptionId} className="w-full sm:w-48">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {REFRESH_INTERVALS.map((option) => (
                                        <SelectItem key={option.value} value={String(option.value)}>{option.label}</SelectItem>
                                    ))}
                                    {intervalIsListed ? null : (
                                        <SelectItem value={String(refreshInterval)}>{customIntervalLabel(refreshInterval)}</SelectItem>
                                    )}
                                </SelectContent>
                            </Select>
                        )}
                    </SettingRow>
                    <SettingRow
                        label="System namespaces"
                        description="Lists kube-system, kube-public and kube-node-lease in the namespace picker."
                    >
                        {({ controlId, descriptionId }) => (
                            <Switch id={controlId} aria-describedby={descriptionId} checked={showSystemNamespaces} onCheckedChange={setShowSystemNamespaces} />
                        )}
                    </SettingRow>
                </SettingsSection>

                <SettingsSection title="Protected contexts">
                    <ProtectedContexts />
                </SettingsSection>

                <SettingsSection title="About">
                    <AboutBridge />
                </SettingsSection>
            </div>
        </div>
    )
}
