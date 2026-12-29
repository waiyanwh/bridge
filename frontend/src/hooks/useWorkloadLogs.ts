import { useMemo, useState } from 'react'
import { getAggregatedLogsWebSocketUrl } from '@/api'
import { useLogStream, type StreamStatus } from './useLogStream'

export interface WorkloadLogLine {
    pod: string
    container: string
    message: string
}

interface UseWorkloadLogsOptions {
    namespace: string
    /** Label selector that picks the pods, e.g. `app=frontend`. */
    selector?: string
    /** Workload kind and name; the backend resolves the pods from the workload when both are given. */
    resourceType?: string
    resourceName?: string
    enabled?: boolean
}

export interface UseWorkloadLogsResult {
    lines: WorkloadLogLine[]
    /** Lines dropped from the front of `lines`; `offset + index` is a stable key. */
    offset: number
    /** Pods the backend is streaming from, once it has announced them. */
    pods: string[]
    status: StreamStatus
    /** Message for the user when the stream failed, otherwise null. */
    error: string | null
    clear: () => void
    reconnect: () => void
}

const SERVER_ERROR_PREFIX = 'ERROR:'
const NO_PODS: string[] = []

/** Merged log stream from every pod of a workload. */
export function useWorkloadLogs({
    namespace,
    selector,
    resourceType,
    resourceName,
    enabled = true,
}: UseWorkloadLogsOptions): UseWorkloadLogsResult {
    // Stream facts are stored with the URL they belong to, so a new stream never shows the old one's pods or error.
    const [announced, setAnnounced] = useState<{ url: string; pods: string[] } | null>(null)
    const [serverError, setServerError] = useState<{ url: string; message: string } | null>(null)

    const url = useMemo(
        () => enabled && namespace && (selector || (resourceType && resourceName))
            ? getAggregatedLogsWebSocketUrl({ namespace, selector, type: resourceType, name: resourceName })
            : null,
        [enabled, namespace, selector, resourceType, resourceName],
    )

    const stream = useLogStream<WorkloadLogLine>({
        url,
        parse: (data) => {
            if (!url) return []
            // Failures arrive as one plain-text frame before the socket closes.
            if (data.startsWith(SERVER_ERROR_PREFIX)) {
                setServerError({ url, message: data.slice(SERVER_ERROR_PREFIX.length).trim() })
                return []
            }
            const frame = JSON.parse(data) as { type?: string; pods?: string[]; pod?: string; container?: string; message?: unknown }
            if (frame.type === 'init') {
                setAnnounced({ url, pods: Array.isArray(frame.pods) ? frame.pods : [] })
                return []
            }
            if (typeof frame.message !== 'string') return []
            return [{ pod: frame.pod ?? '', container: frame.container ?? '', message: frame.message }]
        },
    })

    let error: string | null = null
    if (serverError && serverError.url === url) error = serverError.message
    else if (stream.status === 'error') error = "Couldn't connect to the log stream."

    return {
        lines: stream.lines,
        offset: stream.offset,
        pods: announced && announced.url === url ? announced.pods : NO_PODS,
        status: stream.status,
        error,
        clear: stream.clear,
        reconnect: () => {
            setServerError(null)
            stream.reconnect()
        },
    }
}
