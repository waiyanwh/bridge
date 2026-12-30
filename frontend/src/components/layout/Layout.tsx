import { useEffect, useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { Sidebar } from './Sidebar'
import { ProtectionStrip, TopBar } from './TopBar'

interface LayoutProps {
    children: ReactNode
}

/**
 * App shell: the sidebar and top bar stay put and only the page area scrolls. Because the page
 * scrolls inside its own region (with a reserved scrollbar gutter), opening a dialog or sheet
 * never changes the width of what is behind it.
 */
export function Layout({ children }: LayoutProps) {
    const { pathname } = useLocation()
    const mainRef = useRef<HTMLElement>(null)

    useEffect(() => {
        // Each page starts at the top; without this the scroll position leaks from the previous page.
        mainRef.current?.scrollTo(0, 0)
    }, [pathname])

    return (
        <div className="flex h-dvh overflow-hidden bg-background">
            <a
                href="#main"
                className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[70] focus:rounded-md focus:border focus:bg-background focus:px-3 focus:py-2 focus:text-sm"
            >
                Skip to content
            </a>
            <Sidebar />
            <div className="flex min-w-0 flex-1 flex-col">
                <TopBar />
                <ProtectionStrip />
                <main
                    id="main"
                    ref={mainRef}
                    tabIndex={-1}
                    className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 outline-none [scrollbar-gutter:stable] sm:px-5 lg:px-6"
                >
                    {/* The vertical padding is in here: on the scroller it would hold sticky table headers 20px down, with rows showing above them. */}
                    <div className="mx-auto w-full max-w-[110rem] py-5">{children}</div>
                </main>
            </div>
        </div>
    )
}
