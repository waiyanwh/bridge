import { useCallback, useEffect, useRef, useState } from 'react'
import { STREAM_CONTEXT_SWITCHED } from '@/api'
import { useCheckContext } from '@/context/ClusterContext'

/** `switched`: Bridge was connected to another cluster, which ends every stream of the previous one. */
export type StreamStatus = 'idle' | 'connecting' | 'open' | 'closed' | 'switched' | 'error'

export interface LogStreamOptions<T> {
    /** WebSocket URL, or null to stay disconnected. */
    url: string | null
    /** Turns one message into zero or more lines. A message it throws on is skipped. */
    parse: (data: string) => T[]
    /** Lines kept in memory; older ones are dropped. */
    maxLines?: number
}

export interface LogStream<T> {
    lines: T[]
    /** Number of lines dropped from the front. `offset + index` is a stable key for a line. */
    offset: number
    status: StreamStatus
    clear: () => void
    reconnect: () => void
}

const FLUSH_MS = 80

/**
 * Streams lines over a WebSocket without re-rendering per message: lines are queued and
 * committed at most ~12 times a second, and the buffer is capped so a chatty pod left open
 * for hours cannot exhaust memory.
 */
export function useLogStream<T>({ url, parse, maxLines = 5000 }: LogStreamOptions<T>): LogStream<T> {
    const [buffer, setBuffer] = useState<{ lines: T[]; offset: number }>({ lines: [], offset: 0 })
    const [status, setStatus] = useState<StreamStatus>(url ? 'connecting' : 'idle')
    const [attempt, setAttempt] = useState(0)
    const checkContext = useCheckContext()

    const parseRef = useRef(parse)
    useEffect(() => {
        parseRef.current = parse
    }, [parse])

    const pending = useRef<T[]>([])
    const pendingDropped = useRef(0)
    const timer = useRef<number | null>(null)

    const flush = useCallback(() => {
        timer.current = null
        const incoming = pending.current
        const droppedWhileQueued = pendingDropped.current
        if (incoming.length === 0 && droppedWhileQueued === 0) return
        pending.current = []
        pendingDropped.current = 0
        setBuffer((previous) => {
            const merged = previous.lines.concat(incoming)
            const overflow = Math.max(0, merged.length - maxLines)
            return {
                lines: overflow > 0 ? merged.slice(overflow) : merged,
                offset: previous.offset + overflow + droppedWhileQueued,
            }
        })
    }, [maxLines])

    const resetQueue = useCallback(() => {
        if (timer.current !== null) {
            window.clearTimeout(timer.current)
            timer.current = null
        }
        pending.current = []
        pendingDropped.current = 0
    }, [])

    useEffect(() => {
        if (!url) {
            setStatus('idle')
            return
        }

        let active = true
        setStatus('connecting')
        setBuffer({ lines: [], offset: 0 })

        const socket = new WebSocket(url)
        socket.onopen = () => {
            if (active) setStatus('open')
        }
        socket.onmessage = (event) => {
            if (!active || typeof event.data !== 'string') return
            let items: T[]
            try {
                items = parseRef.current(event.data)
            } catch {
                return
            }
            if (items.length === 0) return
            const queue = pending.current
            for (const item of items) queue.push(item)
            // A hidden tab throttles timers; never let the queue outgrow the buffer it feeds.
            if (queue.length > maxLines) {
                const extra = queue.length - maxLines
                queue.splice(0, extra)
                pendingDropped.current += extra
            }
            if (timer.current === null) timer.current = window.setTimeout(flush, FLUSH_MS)
        }
        socket.onerror = () => {
            if (active) setStatus('error')
        }
        socket.onclose = (event) => {
            if (!active) return
            flush()
            if (event.code === STREAM_CONTEXT_SWITCHED) {
                setStatus('switched')
                checkContext()
                return
            }
            setStatus((current) => (current === 'error' ? current : 'closed'))
        }

        return () => {
            active = false
            socket.close()
            resetQueue()
        }
    }, [url, attempt, maxLines, flush, resetQueue, checkContext])

    const clear = useCallback(() => {
        resetQueue()
        setBuffer((previous) => ({ lines: [], offset: previous.offset + previous.lines.length }))
    }, [resetQueue])

    const reconnect = useCallback(() => setAttempt((value) => value + 1), [])

    return { lines: buffer.lines, offset: buffer.offset, status, clear, reconnect }
}
