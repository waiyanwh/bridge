import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
    DEVICE_AUTH_WAIT_SECONDS,
    TOKEN_CREATION_FAILED,
    errorMessage,
    isApiError,
    fetchAWSProfiles,
    fetchContextAWSMappings,
    setContextAWSProfile,
    triggerSSOLogin,
    fetchSSOSessions,
    syncSSOAccounts,
    triggerSSOSessionLogin,
    // Bridge-managed (isolated) APIs
    startDeviceAuth,
    completeDeviceAuth,
    checkAuthStatus,
    fetchBridgeSessions,
    addBridgeSession,
    syncBridgeSession,
    deleteBridgeSession,
    fetchBridgeContextMappings,
    mapContextToRole,
    deleteContextMapping,
    connectionOfStoredMapping,
    reloadContext,
    type AWSProfilesResponse,
    type ContextAWSMappingsResponse,
    type SSOSessionsResponse,
    type SSOSyncRequest,
    type SSOSessionLoginRequest,
    type DeviceAuthRequest,
    type CompleteAuthRequest,
    type BridgeSessionsResponse,
    type AddSessionRequest,
    type BridgeContextMappingsResponse,
    type ContextMappingRequest,
    type ConnectionResult,
    type MappingChangeResponse,
    type FailedAccount,
} from '@/api'
import { CLUSTER_SCOPE, CONTEXTS_KEY } from '@/context/ClusterContext'
import { usePollInterval } from './usePollInterval'
import { useQueryKeepingError } from './useQueryKeepingError'

// ---- Legacy profile mode (reads ~/.aws/config) ----

export function useAWSProfiles() {
    return useQuery<AWSProfilesResponse, Error>({
        queryKey: ['aws-profiles'],
        queryFn: ({ signal }) => fetchAWSProfiles(signal),
        staleTime: 60000, // Profiles don't change often
    })
}

export function useContextAWSMappings() {
    return useQuery<ContextAWSMappingsResponse, Error>({
        queryKey: ['context-aws-mappings'],
        queryFn: ({ signal }) => fetchContextAWSMappings(signal),
        refetchInterval: false, // No auto-refresh needed
    })
}

export function useSetContextAWSProfile() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: ({ contextName, awsProfile }: { contextName: string; awsProfile: string }) =>
            setContextAWSProfile(contextName, awsProfile),
        onSuccess: () => {
            // Invalidate mappings to refresh the data
            queryClient.invalidateQueries({ queryKey: ['context-aws-mappings'] })
        },
    })
}

export function useSSOLogin() {
    return useMutation({
        mutationFn: (profile: string) => triggerSSOLogin(profile),
    })
}

export function useSSOSessions() {
    return useQuery<SSOSessionsResponse, Error>({
        queryKey: ['sso-sessions'],
        queryFn: ({ signal }) => fetchSSOSessions(signal),
        staleTime: 60000,
    })
}

export function useSyncSSOAccounts() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: (req?: SSOSyncRequest) => syncSSOAccounts(req),
        onSuccess: () => {
            // Invalidate profiles to refresh the list
            queryClient.invalidateQueries({ queryKey: ['aws-profiles'] })
        },
    })
}

export function useSSOSessionLogin() {
    return useMutation({
        mutationFn: (req: SSOSessionLoginRequest) => triggerSSOSessionLogin(req),
    })
}

// ---- Bridge-managed SSO ----

const BRIDGE_SESSIONS_KEY = ['bridge-sessions'] as const
const BRIDGE_CONTEXT_MAPPINGS_KEY = ['bridge-context-mappings'] as const

/** Prefer `useDeviceAuthorization`, which runs the whole sign-in. */
export function useStartDeviceAuth() {
    return useMutation({
        mutationFn: (req: DeviceAuthRequest) => startDeviceAuth(req),
    })
}

/** Prefer `useDeviceAuthorization`. */
export function useCompleteDeviceAuth() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: (req: CompleteAuthRequest) => completeDeviceAuth(req),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
        },
    })
}

export interface DeviceAuthorizationTarget {
    sessionName: string
    startUrl: string
    region: string
    /** `true` stores a new session once signed in; `false` refreshes the accounts of an existing one. */
    isNew: boolean
}

export type DeviceAuthorizationState =
    | { status: 'idle' }
    /** Asking AWS for a one-time code. */
    | { status: 'starting' }
    /** The code is on screen and Bridge is waiting for the approval. `expiresAt` is epoch milliseconds. */
    | { status: 'waiting'; userCode: string; verificationUrl: string; expiresAt: number }
    /** Signed in; Bridge is reading the accounts and roles. */
    | { status: 'syncing' }
    | { status: 'done'; accountsCount: number; failedAccounts: FailedAccount[] }
    /** The code ran out before it was approved. Nothing is being polled any more. */
    | { status: 'expired' }
    | { status: 'error'; stage: 'start' | 'approval' | 'sync'; message: string }

/** Outcome of an account sync that finished after its dialog was closed. */
export interface DeviceAuthorizationBackgroundResult {
    target: DeviceAuthorizationTarget
    accountsCount?: number
    failedAccounts?: FailedAccount[]
    error?: string
}

interface DeviceAuthorizationAttempt {
    target: DeviceAuthorizationTarget
    controller: AbortController
    timer: number | undefined
    /** Set once nothing shows this attempt any more: the dialog closed or a newer attempt replaced it. */
    detached: boolean
}

function isAbort(error: unknown): boolean {
    return error instanceof DOMException && error.name === 'AbortError'
}

/**
 * Signs in to AWS with the device authorisation flow and then loads the session's accounts.
 *
 * - The device code and the client secret from AWS stay in the backend. The browser only gets an ID
 *   for them, which works for one completion request.
 * - The backend polls AWS for as long as the completion request is open. `cancel`, unmounting and
 *   the expiry of the code all abort that request, which stops the polling.
 * - Once the sign-in is approved the account sync is not interrupted: closing the dialog lets it
 *   finish and reports the outcome through `onBackgroundResult`.
 */
export function useDeviceAuthorization(options: {
    onBackgroundResult?: (result: DeviceAuthorizationBackgroundResult) => void
} = {}) {
    const queryClient = useQueryClient()
    const [state, setState] = useState<DeviceAuthorizationState>({ status: 'idle' })
    const attemptRef = useRef<DeviceAuthorizationAttempt | null>(null)
    const backgroundRef = useRef(options.onBackgroundResult)
    useEffect(() => {
        backgroundRef.current = options.onBackgroundResult
    })

    const detach = useCallback(() => {
        const attempt = attemptRef.current
        if (!attempt) return
        attemptRef.current = null
        attempt.detached = true
        window.clearTimeout(attempt.timer)
        attempt.controller.abort()
    }, [])

    // Leaving the page (or closing the dialog that owns this hook) must not leave the backend polling AWS.
    useEffect(() => detach, [detach])

    const sync = useCallback(async (attempt: DeviceAuthorizationAttempt) => {
        const { target } = attempt
        const show = (next: DeviceAuthorizationState) => {
            if (!attempt.detached) setState(next)
        }
        show({ status: 'syncing' })
        try {
            const result = target.isNew
                ? await addBridgeSession({ sessionName: target.sessionName, startUrl: target.startUrl, region: target.region })
                : await syncBridgeSession(target.sessionName)
            const { accountsCount, failedAccounts } = result
            if (attempt.detached) backgroundRef.current?.({ target, accountsCount, failedAccounts })
            else show({ status: 'done', accountsCount, failedAccounts })
        } catch (error) {
            const message = errorMessage(error, "Couldn't load the accounts of this session.")
            if (attempt.detached) backgroundRef.current?.({ target, error: message })
            else show({ status: 'error', stage: 'sync', message })
        } finally {
            void queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
            void queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
        }
    }, [queryClient])

    const start = useCallback(async (target: DeviceAuthorizationTarget) => {
        detach()
        const attempt: DeviceAuthorizationAttempt = { target, controller: new AbortController(), timer: undefined, detached: false }
        attemptRef.current = attempt
        const { signal } = attempt.controller
        const show = (next: DeviceAuthorizationState) => {
            if (!attempt.detached) setState(next)
        }

        show({ status: 'starting' })
        let authorization
        try {
            authorization = await startDeviceAuth({ startUrl: target.startUrl, region: target.region }, signal)
        } catch (error) {
            if (!isAbort(error)) show({ status: 'error', stage: 'start', message: errorMessage(error, "Couldn't start AWS sign-in.") })
            return
        }
        if (attempt.detached) return

        // The backend stops waiting after five minutes even when AWS gave the code a longer life.
        const lifetime = authorization.expiresIn > 0 ? Math.min(authorization.expiresIn, DEVICE_AUTH_WAIT_SECONDS) : DEVICE_AUTH_WAIT_SECONDS
        let expired = false
        attempt.timer = window.setTimeout(() => {
            expired = true
            attempt.controller.abort()
            show({ status: 'expired' })
        }, lifetime * 1000)
        show({
            status: 'waiting',
            userCode: authorization.userCode,
            verificationUrl: authorization.verificationUriComplete || authorization.verificationUri,
            expiresAt: Date.now() + lifetime * 1000,
        })

        try {
            await completeDeviceAuth({ authorizationId: authorization.authorizationId }, signal)
        } catch (error) {
            window.clearTimeout(attempt.timer)
            if (isAbort(error) || expired) return
            const message = errorMessage(error, "AWS sign-in didn't complete.")
            const refused = isApiError(error) && error.code === TOKEN_CREATION_FAILED
            if (refused && /denied|rejected/i.test(message)) {
                show({ status: 'error', stage: 'approval', message: 'The sign-in was not approved in the browser.' })
            } else if (refused && /expired|timed out|deadline/i.test(message)) {
                show({ status: 'expired' })
            } else {
                show({ status: 'error', stage: 'approval', message })
            }
            return
        }
        window.clearTimeout(attempt.timer)
        if (signal.aborted) {
            // The approval arrived in the same moment the user stopped or the code ran out. Do not add a
            // session nobody is waiting for, but show that the start URL may be signed in now.
            void queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
            return
        }
        // Signed in. From here on nothing is aborted: the sync finishes even if the dialog closes.
        await sync(attempt)
    }, [detach, queryClient, sync])

    /** Stops waiting for the approval and returns to `idle`. A sync that already started keeps running. */
    const cancel = useCallback(() => {
        detach()
        setState({ status: 'idle' })
    }, [detach])

    /**
     * Stops waiting like `cancel`, but leaves the last state in place: for a dialog that is closing
     * and should not change its content while it fades out. The next `start` replaces the state.
     */
    const stop = detach

    /** After `error` at stage `sync`: loads the accounts again without a new sign-in. */
    const retrySync = useCallback(() => {
        const attempt = attemptRef.current
        if (attempt && !attempt.detached) void sync(attempt)
    }, [sync])

    return { state, start, cancel, stop, retrySync }
}

export function useCheckAuthStatus(startUrl: string, enabled: boolean = false) {
    return useQuery({
        queryKey: ['auth-status', startUrl],
        queryFn: ({ signal }) => checkAuthStatus(startUrl, signal),
        enabled,
        refetchInterval: enabled ? 3000 : false, // Poll every 3 seconds when enabled
    })
}

export function useBridgeSessions() {
    const interval = usePollInterval()
    return useQueryKeepingError<BridgeSessionsResponse>({
        queryKey: BRIDGE_SESSIONS_KEY,
        queryFn: ({ signal }) => fetchBridgeSessions(signal),
        staleTime: 30000,
        // A sign-in expires on its own; the answer is read from local files, so asking again is cheap.
        // Turning auto-refresh off in Settings stops this too.
        refetchInterval: interval === false ? false : 60000,
    })
}

export function useAddBridgeSession() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: (req: AddSessionRequest) => addBridgeSession(req),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
            queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
        },
    })
}

export function useSyncBridgeSession() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: (sessionName: string) => syncBridgeSession(sessionName),
        // Also after a failure: a sync that was refused means the sign-in state on screen is out of date.
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
            // Mappings show the account names that sessions know.
            queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
        },
    })
}

export function useDeleteBridgeSession() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: (sessionName: string) => deleteBridgeSession(sessionName),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_SESSIONS_KEY })
            queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
        },
    })
}

export function useBridgeContextMappings() {
    return useQueryKeepingError<BridgeContextMappingsResponse>({
        queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY,
        queryFn: ({ signal }) => fetchBridgeContextMappings(signal),
        staleTime: 30000,
    })
}

/** Loads again what the identity Bridge uses for a cluster decides: after a reconnect, all cluster data. */
function refreshConnection(queryClient: QueryClient, result: ConnectionResult | undefined) {
    void queryClient.invalidateQueries({ queryKey: CONTEXTS_KEY })
    // The context keeps its name, so its cached answers (or errors) from the previous identity keep their keys.
    if (result?.connection === 'reconnected') void queryClient.invalidateQueries({ queryKey: [CLUSTER_SCOPE] })
}

/** Tries again to reconnect with a mapping that is already stored. */
export function useReloadContext() {
    const queryClient = useQueryClient()

    return useMutation<ConnectionResult, Error, string>({
        mutationFn: reloadContext,
        onSuccess: (result) => refreshConnection(queryClient, result),
    })
}

export function useMapContextToRole() {
    const queryClient = useQueryClient()

    return useMutation<MappingChangeResponse, Error, ContextMappingRequest>({
        mutationFn: (req) => mapContextToRole(req),
        // Also after a failure: the backend stores the mapping before it edits the kubeconfig,
        // so a failed request can still have added it.
        onSettled: (result, error) => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
            refreshConnection(queryClient, result ?? connectionOfStoredMapping(error))
        },
    })
}

export function useDeleteContextMapping() {
    const queryClient = useQueryClient()

    return useMutation<MappingChangeResponse, Error, string>({
        mutationFn: (contextName) => deleteContextMapping(contextName),
        onSuccess: (result) => {
            queryClient.invalidateQueries({ queryKey: BRIDGE_CONTEXT_MAPPINGS_KEY })
            refreshConnection(queryClient, result)
        },
    })
}

