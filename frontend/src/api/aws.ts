import { isApiError, request, seg } from './client'
import type { ConnectionResult } from './cluster'

/*
 * AWS endpoints are not tied to the active Kubernetes context, so every call here
 * skips the context guard. The backend reports an expired or missing SSO login with
 * the error code `SSO_LOGIN_REQUIRED`; read it from `ApiError.code`.
 */

export const SSO_LOGIN_REQUIRED = 'SSO_LOGIN_REQUIRED'

// ---- Legacy profile mode (reads ~/.aws/config) ----

export interface AWSProfilesResponse {
    profiles: string[]
    count: number
}

export interface ContextAWSMapping {
    contextName: string
    clusterName: string
    userName: string
    awsProfile: string
}

export interface ContextAWSMappingsResponse {
    mappings: ContextAWSMapping[]
    count: number
}

export interface SetAWSProfileRequest {
    contextName: string
    awsProfile: string
}

export interface SetAWSProfileResponse {
    success: boolean
    message: string
    contextName: string
    awsProfile: string
}

export interface SSOLoginRequest {
    profile: string
}

export interface SSOLoginResponse {
    success: boolean
    message: string
    profile: string
}

export function fetchAWSProfiles(signal?: AbortSignal): Promise<AWSProfilesResponse> {
    return request('/aws/profiles', { signal, skipContext: true, fallback: "Couldn't load AWS profiles." })
}

export function fetchContextAWSMappings(signal?: AbortSignal): Promise<ContextAWSMappingsResponse> {
    return request('/system/context/aws-mappings', { signal, skipContext: true, fallback: "Couldn't load AWS profile mappings." })
}

export function setContextAWSProfile(contextName: string, awsProfile: string): Promise<SetAWSProfileResponse> {
    const body: SetAWSProfileRequest = { contextName, awsProfile }
    return request('/system/context/aws-profile', { method: 'POST', body, skipContext: true, fallback: "Couldn't save the AWS profile." })
}

export function triggerSSOLogin(profile: string): Promise<SSOLoginResponse> {
    const body: SSOLoginRequest = { profile }
    return request('/aws/sso-login', { method: 'POST', body, skipContext: true, fallback: "Couldn't start the AWS SSO login." })
}

// ---- Legacy SSO sync ----

export interface SSOSessionInfo {
    name: string
    startUrl: string
    region: string
}

export interface SSOSessionsResponse {
    sessions: SSOSessionInfo[]
    count: number
}

export interface SSOSyncRequest {
    ssoStartUrl?: string
    ssoRegion?: string
    ssoSessionName?: string
}

export interface SSOSyncResponse {
    success: boolean
    message: string
    newProfiles: number
    totalAccounts: number
    totalRoles: number
    profiles: string[]
}

export interface SSOSessionLoginRequest {
    sessionName?: string
    startUrl?: string
    region?: string
}

export function fetchSSOSessions(signal?: AbortSignal): Promise<SSOSessionsResponse> {
    return request('/aws/sso/sessions', { signal, skipContext: true, fallback: "Couldn't load AWS SSO sessions." })
}

export function syncSSOAccounts(req?: SSOSyncRequest): Promise<SSOSyncResponse> {
    return request('/aws/sso/sync', { method: 'POST', body: req ?? {}, skipContext: true, fallback: "Couldn't sync AWS SSO accounts." })
}

export function triggerSSOSessionLogin(req: SSOSessionLoginRequest): Promise<SSOLoginResponse> {
    return request('/aws/sso/login', { method: 'POST', body: req, skipContext: true, fallback: "Couldn't start the AWS SSO login." })
}

// ---- Bridge-managed SSO (sessions stored by Bridge, no AWS CLI) ----

export interface DeviceAuthRequest {
    startUrl: string
    region: string
}

export interface DeviceAuthResponse {
    userCode: string
    verificationUri: string
    verificationUriComplete: string
    expiresIn: number
    interval: number
    /** Names this sign-in in the completion call. Works once. The device code and client secret stay in the backend. */
    authorizationId: string
}

export interface CompleteAuthRequest {
    authorizationId: string
}

export interface TokenResponse {
    success: boolean
    message: string
    expiresAt: string
}

export interface AuthStatusResponse {
    isLoggedIn: boolean
    /** Always present. Go's zero time (`0001-01-01T00:00:00Z`) when Bridge holds no token for the start URL. */
    tokenExpiry: string
    /** Whether Bridge renews the sign-in by itself. `tokenExpiry` is then not when the sign-in ends. */
    renewable: boolean
}

export interface BridgeAccount {
    accountId: string
    accountName: string
    email?: string
    /** `null` when the stored session has no role list for the account (a nil Go slice). */
    roles: string[] | null
}

export interface BridgeSession {
    name: string
    startUrl: string
    region: string
    /** Whether Bridge holds a sign-in for the start URL that works right now or that it can renew. */
    isLoggedIn: boolean
    /** Token expiry as recorded by the last sync. It is out of date after signing in again without a sync; trust `isLoggedIn`. */
    tokenExpiry?: string
    /**
     * `true` when Bridge renews the sign-in by itself, until the IAM Identity Center session ends. AWS does not
     * tell when that is, so there is no end to show: `tokenExpiry` is only the end of one short-lived access token.
     * Left out for a sign-in made before Bridge could renew them.
     */
    renewable?: boolean
    /** `true` when a renewable sign-in cannot be renewed any more. Bridge does not know when that happened. */
    sessionEnded?: boolean
    lastSynced?: string
    /** Left out by the backend when the session has no accounts. */
    accounts?: BridgeAccount[] | null
}

export interface BridgeSessionsResponse {
    /** `null` when there are no sessions (a nil Go slice). */
    sessions: BridgeSession[] | null
    count: number
}

export interface AddSessionRequest {
    sessionName: string
    startUrl: string
    region: string
}

export interface ContextMappingRequest {
    contextName: string
    sessionName: string
    accountId: string
    roleName: string
}

export interface BridgeContextMapping {
    contextName: string
    /** `''` when the context is not in the kubeconfig Bridge has loaded. */
    clusterName: string
    sessionName: string
    accountId: string
    /** Left out when no stored session lists the account. */
    accountName?: string
    roleName: string
    updatedAt: string
}

export interface BridgeContextMappingsResponse {
    /** `null` when there are no mappings (a nil Go slice). */
    mappings: BridgeContextMapping[] | null
    count: number
}

/** An account AWS listed but whose roles Bridge could not read. */
export interface FailedAccount {
    accountId: string
    accountName: string
    reason: string
    /** True when the session still has the account, with the roles of an earlier sync. Otherwise it is missing from the session. */
    previousRolesKept: boolean
}

export interface SessionSyncResponse {
    success: boolean
    message: string
    accountsCount: number
    failedAccounts: FailedAccount[]
}

export interface SSOActionResponse {
    success: boolean
    message: string
}

/** A mapping that was stored or deleted. That holds even when `connection` is `failed`. */
export type MappingChangeResponse = SSOActionResponse & ConnectionResult

/**
 * How long `POST /aws/sso/device/complete` waits for the approval before it gives up. The backend
 * hard-codes five minutes, whatever lifetime AWS gave the code in `expiresIn`.
 */
export const DEVICE_AUTH_WAIT_SECONDS = 300

/** Error code of a device authorisation that was not approved: denied, expired, or timed out. */
export const TOKEN_CREATION_FAILED = 'TOKEN_CREATION_FAILED'

/** Error code of a role mapping that was stored although the kubeconfig could not be edited. */
export const KUBECONFIG_UPDATE_FAILED = 'KUBECONFIG_UPDATE_FAILED'

/** What became of the connection when a mapping was stored but the request failed with `KUBECONFIG_UPDATE_FAILED`. */
export function connectionOfStoredMapping(error: unknown): ConnectionResult | undefined {
    if (!isApiError(error) || error.code !== KUBECONFIG_UPDATE_FAILED) return undefined
    const { connection, reconnectError } = error.body as Partial<ConnectionResult>
    return connection && { connection, reconnectError }
}

export function startDeviceAuth(req: DeviceAuthRequest, signal?: AbortSignal): Promise<DeviceAuthResponse> {
    return request('/aws/sso/device/start', { method: 'POST', body: req, signal, skipContext: true, fallback: "Couldn't start AWS sign-in." })
}

/**
 * Resolves once the user approves the sign-in in their browser. The backend polls AWS for as long
 * as this request stays open, so abort `signal` to stop the polling.
 */
export function completeDeviceAuth(req: CompleteAuthRequest, signal?: AbortSignal): Promise<TokenResponse> {
    return request('/aws/sso/device/complete', { method: 'POST', body: req, signal, skipContext: true, fallback: "AWS sign-in didn't complete." })
}

export function checkAuthStatus(startUrl: string, signal?: AbortSignal): Promise<AuthStatusResponse> {
    return request('/aws/sso/device/status', { query: { startUrl }, signal, skipContext: true, fallback: "Couldn't check the AWS sign-in status." })
}

export function fetchBridgeSessions(signal?: AbortSignal): Promise<BridgeSessionsResponse> {
    return request('/aws/sso/bridge/sessions', { signal, skipContext: true, fallback: "Couldn't load AWS sessions." })
}

export function addBridgeSession(req: AddSessionRequest): Promise<SessionSyncResponse> {
    return request('/aws/sso/bridge/sessions', { method: 'POST', body: req, skipContext: true, fallback: "Couldn't add the AWS session." })
}

export function syncBridgeSession(sessionName: string): Promise<SessionSyncResponse> {
    return request(`/aws/sso/bridge/sessions/${seg(sessionName)}/sync`, { method: 'POST', skipContext: true, fallback: "Couldn't sync the AWS session." })
}

export function deleteBridgeSession(sessionName: string): Promise<SSOActionResponse> {
    return request(`/aws/sso/bridge/sessions/${seg(sessionName)}`, { method: 'DELETE', skipContext: true, fallback: "Couldn't remove the AWS session." })
}

export function fetchBridgeContextMappings(signal?: AbortSignal): Promise<BridgeContextMappingsResponse> {
    return request('/aws/sso/bridge/context-mappings', { signal, skipContext: true, fallback: "Couldn't load cluster-to-role mappings." })
}

export function mapContextToRole(req: ContextMappingRequest): Promise<MappingChangeResponse> {
    return request('/aws/sso/bridge/context-mapping', { method: 'POST', body: req, skipContext: true, fallback: "Couldn't save the role mapping." })
}

export function deleteContextMapping(contextName: string): Promise<MappingChangeResponse> {
    return request(`/aws/sso/bridge/context-mapping/${seg(contextName)}`, { method: 'DELETE', skipContext: true, fallback: "Couldn't remove the role mapping." })
}
