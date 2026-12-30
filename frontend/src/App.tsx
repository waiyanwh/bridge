import { Fragment, Suspense, useEffect, type ReactNode } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { setShellAppearance } from '@/api'
import { CommandPalette } from '@/components/CommandPalette'
import { ClusterBoundary, Layout, PageSkeleton, RouteErrorBoundary } from '@/components/layout'
import { Toaster } from '@/components/ui/toast'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ClusterProvider, useActiveContext } from '@/context/ClusterContext'
import { ProtectionProvider } from '@/context/ProtectionContext'
import { SettingsProvider } from '@/context/SettingsContext'
import { ThemeProvider, useTheme } from '@/context/ThemeContext'
import { useSystemInfo } from '@/hooks'
import { queryClient } from '@/lib/queryClient'
import { NotFoundPage } from '@/pages/NotFoundPage'
import { appRoutes, detailRoutes, matchRoute, type RouteMeta } from '@/routes'
import { useUIStore } from '@/store'

const APP_NAME = 'Bridge'

/**
 * Remounts the page when Bridge connects to another cluster. Open sheets, terminals and log
 * streams belong to the cluster they were opened on and must not survive the switch.
 */
function ContextScope({ children }: { children: ReactNode }) {
    const context = useActiveContext()
    return <Fragment key={context}>{children}</Fragment>
}

function RoutedPage({ route }: { route: RouteMeta }) {
    const Page = route.component
    // Settings and AWS sign-in must work before any cluster is reachable.
    if (route.scope === 'global') return <Page />
    return (
        <ClusterBoundary>
            <ContextScope>
                <Page />
            </ContextScope>
        </ClusterBoundary>
    )
}

function useDocumentTitle() {
    const { pathname } = useLocation()
    useEffect(() => {
        const route = matchRoute(pathname)
        if (!route) {
            document.title = `Page not found · ${APP_NAME}`
            return
        }
        // Detail pages lead with the thing being looked at, so browser tabs and history stay tellable apart.
        const isDetail = route.path.includes(':')
        let subject = ''
        if (isDetail) {
            try {
                subject = decodeURIComponent(pathname.split('/').pop() ?? '')
            } catch {
                subject = ''
            }
        }
        document.title = [subject, route.label, APP_NAME].filter(Boolean).join(' · ')
    }, [pathname])
}

/** Desktop app: keeps the native window (title bar, background while loading) in the page's theme. */
function useShellAppearance(isDesktop: boolean) {
    const { theme, resolvedTheme } = useTheme()
    useEffect(() => {
        if (!isDesktop) return
        // Cosmetic: when it fails the window keeps the colour it had.
        setShellAppearance(resolvedTheme, theme === 'system').catch(() => {})
    }, [isDesktop, theme, resolvedTheme])
}

function AppShell() {
    const { pathname } = useLocation()
    const isCommandPaletteOpen = useUIStore((state) => state.isCommandPaletteOpen)
    const setCommandPaletteOpen = useUIStore((state) => state.setCommandPaletteOpen)
    useDocumentTitle()
    // Loaded once; tells link and download helpers whether Bridge runs in its desktop window.
    const systemInfo = useSystemInfo()
    useShellAppearance(systemInfo.data?.desktop === true)

    return (
        <>
            <Layout>
                {/* Navigations are transitions, so the current page stays visible while the next one's code loads. */}
                <Suspense fallback={<PageSkeleton />}>
                    <RouteErrorBoundary resetKey={pathname}>
                        <Routes>
                            {[...appRoutes, ...detailRoutes].map((route) => (
                                <Route key={route.path} path={route.path} element={<RoutedPage route={route} />} />
                            ))}
                            <Route path="*" element={<NotFoundPage />} />
                        </Routes>
                    </RouteErrorBoundary>
                </Suspense>
            </Layout>
            <CommandPalette open={isCommandPaletteOpen} onOpenChange={setCommandPaletteOpen} />
        </>
    )
}

function App() {
    return (
        <QueryClientProvider client={queryClient}>
            <ThemeProvider>
                <SettingsProvider>
                    <TooltipProvider>
                        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                            <ClusterProvider>
                                <ProtectionProvider>
                                    <AppShell />
                                </ProtectionProvider>
                            </ClusterProvider>
                        </BrowserRouter>
                        <Toaster position="bottom-right" />
                    </TooltipProvider>
                </SettingsProvider>
            </ThemeProvider>
        </QueryClientProvider>
    )
}

export default App
