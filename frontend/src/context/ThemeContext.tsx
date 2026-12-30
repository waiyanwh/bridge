import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export type Theme = 'system' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'

interface ThemeContextType {
    theme: Theme
    resolvedTheme: ResolvedTheme
    setTheme: (theme: Theme) => void
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined)
const THEME_STORAGE_KEY = 'bridge_theme'
// Window chrome colour per theme: the page background. Keep in sync with the inline script in index.html.
const THEME_COLORS: Record<ResolvedTheme, string> = { dark: '#0d1017', light: '#f9fafb' }

function getSystemTheme(): ResolvedTheme {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function getInitialTheme(): Theme {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
}

const SWITCHING_ATTRIBUTE = 'data-theme-switching'
let switchingFrame: number | undefined

function endThemeSwitch() {
    if (switchingFrame !== undefined) cancelAnimationFrame(switchingFrame)
    switchingFrame = undefined
    document.documentElement.removeAttribute(SWITCHING_ATTRIBUTE)
}

// Transitions stay off until the new colours have been painted, so everything changes at once.
function suppressTransitions() {
    if (switchingFrame !== undefined) cancelAnimationFrame(switchingFrame)
    document.documentElement.setAttribute(SWITCHING_ATTRIBUTE, '')
    switchingFrame = requestAnimationFrame(() => {
        switchingFrame = requestAnimationFrame(endThemeSwitch)
    })
}

function applyResolvedTheme(theme: ResolvedTheme, isSwitch: boolean) {
    const root = document.documentElement
    if (isSwitch) suppressTransitions()
    root.classList.remove('theme-light', 'theme-dark', 'theme-bridge', 'dark')
    root.classList.add(`theme-${theme}`)
    root.classList.toggle('dark', theme === 'dark')
    root.dataset.resolvedTheme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme])
}

export function ThemeProvider({ children }: { children: ReactNode }) {
    const [theme, setThemeState] = useState<Theme>(getInitialTheme)
    const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
        theme === 'system' ? getSystemTheme() : theme
    )
    const appliedTheme = useRef<ResolvedTheme | null>(null)

    useEffect(() => endThemeSwitch, [])

    useEffect(() => {
        const media = window.matchMedia('(prefers-color-scheme: dark)')
        const syncTheme = () => {
            const resolved = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
            setResolvedTheme(resolved)
            applyResolvedTheme(resolved, appliedTheme.current !== null && appliedTheme.current !== resolved)
            appliedTheme.current = resolved
        }

        syncTheme()
        media.addEventListener('change', syncTheme)
        return () => media.removeEventListener('change', syncTheme)
    }, [theme])

    const setTheme = useCallback((nextTheme: Theme) => {
        localStorage.setItem(THEME_STORAGE_KEY, nextTheme)
        setThemeState(nextTheme)
    }, [])

    const value = useMemo(() => ({ theme, resolvedTheme, setTheme }), [theme, resolvedTheme, setTheme])

    return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme() {
    const context = useContext(ThemeContext)
    if (!context) {
        throw new Error('useTheme must be used within a ThemeProvider')
    }
    return context
}
