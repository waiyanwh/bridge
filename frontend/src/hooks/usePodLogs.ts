import { useMemo, useState } from 'react'
import { getPodLogsWebSocketUrl } from '@/api'
import { useLogStream, type StreamStatus } from './useLogStream'

interface UsePodLogsOptions {
    namespace: string
    podName: string
    container?: string
    enabled?: boolean
}

export interface UsePodLogsResult {
    logs: string[]
    /** Lines dropped from the front of `logs`; `offset + index` is a stable key. */
    offset: number
    status: StreamStatus
    isConnected: boolean
    /** Message for the user when the stream failed, otherwise null. */
    error: string | null
    clearLogs: () => void
    reconnect: () => void
}

const SERVER_ERROR_PREFIX = 'ERROR: '

export function usePodLogs({ namespace, podName, container, enabled = true }: UsePodLogsOptions): UsePodLogsResult {
    const [serverError, setServerError] = useState<{ url: string; message: string } | null>(null)

    const url = useMemo(
        () => (enabled && namespace && podName ? getPodLogsWebSocketUrl(namespace, podName, container) : null),
        [enabled, namespace, podName, container],
    )

    const stream = useLogStream<string>({
        url,
        parse: (data) => {
            // The backend reports a failed stream as a single prefixed text frame, then closes.
            if (data.startsWith(SERVER_ERROR_PREFIX) && url) {
                setServerError({ url, message: data.slice(SERVER_ERROR_PREFIX.length) })
                return []
            }
            return [data]
        },
    })

    let error: string | null = null
    if (serverError && serverError.url === url) error = serverError.message
    else if (stream.status === 'error') error = "Couldn't connect to the log stream."

    return {
        logs: stream.lines,
        offset: stream.offset,
        status: stream.status,
        isConnected: stream.status === 'open',
        error,
        clearLogs: stream.clear,
        reconnect: () => {
            setServerError(null)
            stream.reconnect()
        },
    }
}
