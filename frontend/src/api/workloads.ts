import { request, seg } from './client'
import type { LabelSelectorInfo } from './network'

export interface DeploymentInfo {
    name: string
    namespace: string
    replicas: string
    readyCount: number
    desiredCount: number
    images: string[]
    age: string
    selector?: Record<string, string>
}

export interface StatefulSetInfo {
    name: string
    namespace: string
    replicas: string
    readyCount: number
    desiredCount: number
    images: string[]
    age: string
    /** Pod selector labels (`spec.selector.matchLabels`). */
    selector?: Record<string, string>
}

export interface DaemonSetInfo {
    name: string
    namespace: string
    /** Nodes that should run the pod. */
    desired: number
    /** Nodes that run it. */
    current: number
    ready: number
    available: number
    images: string[]
    age: string
    /** Pod selector labels (`spec.selector.matchLabels`). */
    selector?: Record<string, string>
    /** Labels a node needs to get a pod (`spec.template.spec.nodeSelector`). Absent: runs on every node. */
    nodeSelector?: Record<string, string>
}

export interface CronJobInfo {
    name: string
    namespace: string
    schedule: string
    /** When the last job was started, as text: `5m ago`, or `Never`. */
    lastScheduleTime: string
    suspend: boolean
    /** Jobs running now. */
    active: number
    age: string
    /** Absent when the spec sets none: the schedule then follows the cluster's controller. */
    timeZone?: string
    /** RFC 3339. Absent when the cron job has never run. */
    lastScheduledAt?: string
    /** RFC 3339. Absent when no run has succeeded. */
    lastSuccessfulAt?: string
    /** `Allow`, `Forbid` or `Replace`. */
    concurrencyPolicy?: string
    startingDeadlineSeconds?: number
    successfulJobsHistoryLimit?: number
    failedJobsHistoryLimit?: number
}

/** Quantities are in Kubernetes notation (`500m`, `2Gi`). */
export interface HPAMetricValue {
    value?: string
    averageValue?: string
    averageUtilization?: number
}

export interface HPAMetric {
    /** `Resource`, `ContainerResource`, `Pods`, `Object` or `External`. */
    type: string
    name: string
    container?: string
    /** What an Object metric describes, as `Kind/name`. */
    object?: string
    selector?: LabelSelectorInfo
    /** `type` is `Utilization`, `Value` or `AverageValue` and says which value counts. */
    target: HPAMetricValue & { type: string }
    /** Absent while the autoscaler reports no reading. */
    current?: HPAMetricValue
}

export interface HPACondition {
    type: string
    status: string
    reason?: string
    message?: string
}

export interface HPAScalingRules {
    stabilizationWindowSeconds?: number
    /** `Max`, `Min` or `Disabled`. */
    selectPolicy?: string
    policies?: { type: string; value: number; periodSeconds: number }[]
}

export interface HPAInfo {
    name: string
    namespace: string
    /** Name of the workload being scaled; `targetKind` is its kind. */
    targetRef: string
    targetKind: string
    minReplicas: number
    maxReplicas: number
    currentReplicas: number
    /** Replica count the autoscaler last calculated; `0` until it has calculated one. */
    desiredReplicas: number
    /**
     * Average CPU or memory utilization against its target, as text: `45% / 80%`, `45%` when the
     * target is not a percentage, `-` when the autoscaler reports no utilization.
     */
    utilization: string
    age: string
    metrics: HPAMetric[]
    conditions: HPACondition[]
    /** Absent when the spec leaves the scaling speed to Kubernetes. */
    behavior?: { scaleUp?: HPAScalingRules; scaleDown?: HPAScalingRules }
}

export interface DeploymentsResponse {
    deployments: DeploymentInfo[]
    namespace: string
    count: number
}

export interface StatefulSetsResponse {
    statefulSets: StatefulSetInfo[]
    namespace: string
    count: number
}

export interface DaemonSetsResponse {
    daemonSets: DaemonSetInfo[]
    namespace: string
    count: number
}

export interface CronJobsResponse {
    cronJobs: CronJobInfo[]
    namespace: string
    count: number
}

export interface HPAResponse {
    hpas: HPAInfo[]
    namespace: string
    count: number
}

export function fetchDeployments(namespace: string = 'default', signal?: AbortSignal): Promise<DeploymentsResponse> {
    return request('/deployments', { query: { namespace }, signal, fallback: "Couldn't load deployments." })
}

export function fetchStatefulSets(namespace: string = 'default', signal?: AbortSignal): Promise<StatefulSetsResponse> {
    return request('/statefulsets', { query: { namespace }, signal, fallback: "Couldn't load stateful sets." })
}

export function fetchDaemonSets(namespace: string = 'default', signal?: AbortSignal): Promise<DaemonSetsResponse> {
    return request('/daemonsets', { query: { namespace }, signal, fallback: "Couldn't load daemon sets." })
}

export function fetchCronJobs(namespace: string = 'default', signal?: AbortSignal): Promise<CronJobsResponse> {
    return request('/cronjobs', { query: { namespace }, signal, fallback: "Couldn't load cron jobs." })
}

export function fetchHPAs(namespace: string = 'default', signal?: AbortSignal): Promise<HPAResponse> {
    return request('/hpa', { query: { namespace }, signal, fallback: "Couldn't load autoscalers." })
}

export interface ActionResponse {
    success: boolean
    message: string
}

export type RestartableWorkload = 'deployment' | 'statefulset' | 'daemonset'
export type ScalableWorkload = 'deployment' | 'statefulset'

export function restartWorkload(kind: RestartableWorkload, namespace: string, name: string): Promise<ActionResponse> {
    return request(`/workloads/${seg(kind)}/${seg(namespace)}/${seg(name)}/restart`, {
        method: 'POST',
        fallback: `Couldn't restart ${name}.`,
    })
}

export function scaleWorkload(
    kind: ScalableWorkload,
    namespace: string,
    name: string,
    replicas: number,
): Promise<ActionResponse> {
    return request(`/workloads/${seg(kind)}/${seg(namespace)}/${seg(name)}/scale`, {
        method: 'POST',
        body: { replicas },
        fallback: `Couldn't scale ${name}.`,
    })
}

export function suspendCronJob(namespace: string, name: string, suspend: boolean): Promise<ActionResponse> {
    return request(`/cronjobs/${seg(namespace)}/${seg(name)}/suspend`, {
        method: 'POST',
        body: { suspend },
        fallback: `Couldn't ${suspend ? 'suspend' : 'resume'} ${name}.`,
    })
}
