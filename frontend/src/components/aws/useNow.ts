import { useEffect, useState } from 'react'

/** The current time, updated every `intervalMs`, for text such as "ends in 5 minutes". */
export function useNow(intervalMs: number): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), intervalMs)
        return () => window.clearInterval(timer)
    }, [intervalMs])
    return now
}
