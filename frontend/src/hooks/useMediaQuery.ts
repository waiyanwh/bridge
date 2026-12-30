import { useEffect, useState } from 'react'

/** Tracks a CSS media query. The first render already has the right answer, so nothing shifts after mount. */
export function useMediaQuery(query: string): boolean {
    const [matches, setMatches] = useState(() => window.matchMedia(query).matches)

    useEffect(() => {
        const media = window.matchMedia(query)
        const update = () => setMatches(media.matches)
        update()
        media.addEventListener('change', update)
        return () => media.removeEventListener('change', update)
    }, [query])

    return matches
}

/** Matches Tailwind's `md` breakpoint: table layouts from here up, stacked cards below. */
export function useIsDesktop(): boolean {
    return useMediaQuery('(min-width: 768px)')
}
