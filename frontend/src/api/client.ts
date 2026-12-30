/**
 * Single transport for every Bridge API call.
 *
 * - Builds URLs under `/api/v1`.
 * - Never assumes an error body is JSON (proxies and crashes return HTML or nothing).
 * - Throws {@link ApiError} with a message that is safe to show to the user.
 * - Sends the Kubernetes context the UI believes is active, so the backend can
 *   refuse a request that would silently hit a different cluster.
 */

export const API_BASE = '/api/v1'

export type QueryValue = string | number | boolean | null | undefined

export interface RequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    /** Query parameters. `undefined` and `null` are dropped; empty strings are kept (the API uses `namespace=` for "all namespaces"). */
    query?: Record<string, QueryValue>
    /** JSON request body. */
    body?: unknown
    signal?: AbortSignal
    /** Message used when the server does not explain the failure. */
    fallback?: string
    /** Set for calls that are not tied to the active cluster (contexts, AWS SSO, system). */
    skipContext?: boolean
}

export class ApiError extends Error {
    /** HTTP status, or 0 when the request never reached the backend. */
    readonly status: number
    /** Machine-readable code from the backend's `error` field, e.g. `SSO_LOGIN_REQUIRED`. */
    readonly code?: string
    readonly body?: unknown

    constructor(message: string, status: number, code?: string, body?: unknown) {
        super(message)
        this.name = 'ApiError'
        this.status = status
        this.code = code
        this.body = body
    }

    get isNetworkError(): boolean {
        return this.status === 0
    }

    /** 4xx responses will not succeed on retry without the user changing something. */
    get isClientError(): boolean {
        return this.status >= 400 && this.status < 500
    }
}

export function isApiError(error: unknown): error is ApiError {
    return error instanceof ApiError
}

/** Human-readable text for any thrown value. */
export function errorMessage(error: unknown, fallback = 'Something went wrong.'): string {
    if (error instanceof Error && error.message) return error.message
    if (typeof error === 'string' && error) return error
    return fallback
}

let activeContext: string | undefined
let scopedContext: string | undefined
let mismatchHandler: ((currentContext: string | undefined) => void) | undefined
let protectedHandler: ((contextName: string | undefined) => void) | undefined

/**
 * Records the context the backend last reported as active. Used for requests that are
 * not wrapped in {@link withContext}.
 */
export function setActiveContext(name: string | undefined): void {
    activeContext = name || undefined
}

export function getActiveContext(): string | undefined {
    return activeContext
}

/**
 * Runs `fn` with every request it starts pinned to `context`, whatever the UI switches to
 * in the meantime. A query for cluster A can then never be answered with data from cluster B:
 * the backend rejects it with `CONTEXT_MISMATCH` instead.
 *
 * Only requests started synchronously inside `fn` are pinned, which covers every function in
 * `src/api` (each starts its request immediately).
 */
export function withContext<T>(context: string | undefined, fn: () => T): T {
    const previous = scopedContext
    scopedContext = context || undefined
    try {
        return fn()
    } finally {
        scopedContext = previous
    }
}

/** Called when the backend reports that it is connected to a different context than the request expected. */
export function onContextMismatch(handler: ((currentContext: string | undefined) => void) | undefined): void {
    mismatchHandler = handler
}

/** Called when the backend refuses a change because its context is protected and not unlocked. */
export function onContextProtected(handler: ((contextName: string | undefined) => void) | undefined): void {
    protectedHandler = handler
}

export const CONTEXT_MISMATCH = 'CONTEXT_MISMATCH'
/** The change was refused: the context is protected and not unlocked. */
export const CONTEXT_PROTECTED = 'CONTEXT_PROTECTED'
/** The cluster rejected the credentials Bridge sent. */
export const CLUSTER_UNAUTHORIZED = 'CLUSTER_UNAUTHORIZED'
/** Bridge has no usable connection to the cluster, typically because the AWS sign-in ran out. */
export const CLIENT_NOT_READY = 'CLIENT_NOT_READY'
/** Close code of a log or exec stream that ended because Bridge was switched to another context. */
export const STREAM_CONTEXT_SWITCHED = 4001

/** True for a failure that ends once the user has valid credentials for the cluster again. */
export function isCredentialError(error: unknown): boolean {
    return isApiError(error) && (error.code === CLUSTER_UNAUTHORIZED || error.code === CLIENT_NOT_READY)
}

export function apiUrl(path: string, query?: Record<string, QueryValue>): string {
    const params = new URLSearchParams()
    if (query) {
        for (const [key, value] of Object.entries(query)) {
            if (value === undefined || value === null) continue
            params.set(key, String(value))
        }
    }
    const search = params.toString()
    return `${API_BASE}${path}${search ? `?${search}` : ''}`
}

/** WebSocket URL on the page's own host; the Vite dev server proxies it to the backend. */
export function wsUrl(path: string, query?: Record<string, QueryValue>): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const context = scopedContext ?? activeContext
    const scoped = context ? { ...query, context } : query
    return `${protocol}//${window.location.host}${apiUrl(path, scoped)}`
}

/** Encodes one path segment. */
export function seg(value: string): string {
    return encodeURIComponent(value)
}

const UNREACHABLE = "Can't reach Bridge. Check that the Bridge process is still running, then retry."

function parseBody(text: string): unknown {
    if (!text) return undefined
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

function field(body: unknown, key: string): string | undefined {
    if (body && typeof body === 'object' && key in body) {
        const value = (body as Record<string, unknown>)[key]
        if (typeof value === 'string' && value.trim()) return value.trim()
    }
    return undefined
}

const CREDENTIALS_REJECTED = 'Your cluster credentials were rejected. Sign in again, then retry.'

function failureMessage(status: number, body: unknown, fallback?: string): string {
    // Kubernetes says no more than "Unauthorized" here.
    if (field(body, 'error') === CLUSTER_UNAUTHORIZED) return CREDENTIALS_REJECTED
    const message = field(body, 'message')
    if (message) return message
    const error = field(body, 'error')
    // The `error` field is usually a code (KUBERNETES_ERROR); only show it when it reads as a sentence.
    if (error && error.includes(' ')) return error
    if (status === 502 || status === 503 || status === 504) return UNREACHABLE
    if (status === 401) return CREDENTIALS_REJECTED
    if (status === 403) return "You don't have permission to do this in the current cluster."
    if (status === 404) return fallback ?? 'That resource no longer exists.'
    return fallback ?? `The request failed (HTTP ${status}).`
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { method = 'GET', query, body, signal, fallback, skipContext = false } = options

    // Read synchronously, before the first await, so `withContext` pins this request.
    const context = skipContext ? undefined : scopedContext ?? activeContext

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    // Percent-encoded: context names (EKS ARNs, user-chosen aliases) are not always valid header text.
    if (context) headers['X-Bridge-Context'] = encodeURIComponent(context)

    let response: Response
    try {
        response = await fetch(apiUrl(path, query), {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal,
        })
    } catch (error) {
        // Cancelled requests must stay recognisable so the query layer can ignore them.
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        throw new ApiError(UNREACHABLE, 0)
    }

    const text = await response.text().catch(() => '')
    const parsed = parseBody(text)

    if (!response.ok) {
        // A dev proxy with no backend behind it answers 500 with an empty body.
        const status = response.status === 500 && !text ? 502 : response.status
        const code = field(parsed, 'error')
        if (response.status === 409 && code === CONTEXT_MISMATCH) {
            mismatchHandler?.(field(parsed, 'currentContext'))
            throw new ApiError(
                'Bridge is now connected to a different cluster than this view was showing. Nothing was changed. The view is reloading.',
                response.status,
                code,
                parsed,
            )
        }
        if (response.status === 403 && code === CONTEXT_PROTECTED) protectedHandler?.(field(parsed, 'contextName'))
        throw new ApiError(failureMessage(status, parsed, fallback), response.status, code, parsed)
    }

    if (response.status === 204 || !text) return undefined as T
    if (parsed === undefined) {
        throw new ApiError('Bridge returned a response it could not read. Retry, and restart Bridge if this continues.', response.status)
    }
    return parsed as T
}
