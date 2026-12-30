import { useEffect, useReducer } from 'react'
import { minutesLeft, untilNextMinute } from './model'

/** Whole minutes until `until`. Renders again when that number changes, so once a minute, and when it reaches 0. */
export function useMinutesLeft(until: string | undefined): number {
    const [tick, update] = useReducer((count: number) => count + 1, 0)
    const minutes = minutesLeft(until, Date.now())
    const isRunning = minutes > 0

    useEffect(() => {
        if (!until || !isRunning) return
        // A little past the boundary, so a timer that fires early does not land in the old minute.
        const timer = window.setTimeout(update, Math.max(0, untilNextMinute(until, Date.now())) + 50)
        // Timers are throttled in a background tab; catch up the moment it is looked at again.
        document.addEventListener('visibilitychange', update)
        return () => {
            window.clearTimeout(timer)
            document.removeEventListener('visibilitychange', update)
        }
    }, [until, isRunning, tick])

    return minutes
}
