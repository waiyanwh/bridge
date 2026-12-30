import { useSyncExternalStore } from 'react'
import { MINUTE_MS } from './grants'

/*
 * One clock for everything that shows time left or passed. It ticks once a minute, on the minute,
 * and only the components that read it re-render: a cell showing "45m left" updates without the
 * table around it rendering again.
 */

const currentMinute = () => Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS

let now = currentMinute()
let timer: number | undefined
const listeners = new Set<() => void>()

function tick() {
    const next = currentMinute()
    if (next !== now) {
        now = next
        for (const listener of listeners) listener()
    }
    schedule()
}

function schedule() {
    window.clearTimeout(timer)
    // A little past the boundary, so a timer that fires early does not land in the old minute.
    timer = window.setTimeout(tick, MINUTE_MS - (Date.now() % MINUTE_MS) + 50)
}

// Timers are throttled in a background tab; catch up the moment it is looked at again.
function handleVisibility() {
    if (document.visibilityState === 'visible') tick()
}

function subscribe(listener: () => void) {
    if (listeners.size === 0) {
        schedule()
        document.addEventListener('visibilitychange', handleVisibility)
    }
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
            window.clearTimeout(timer)
            document.removeEventListener('visibilitychange', handleVisibility)
        }
    }
}

function getSnapshot() {
    // Nobody is listening, so nothing keeps `now` current: read the clock. The value is the same
    // for every call within a minute, which is what makes it usable as a snapshot.
    if (listeners.size === 0) now = currentMinute()
    return now
}

/** The current time in milliseconds, rounded down to the minute and updated once a minute. */
export function useMinuteClock(): number {
    return useSyncExternalStore(subscribe, getSnapshot)
}
