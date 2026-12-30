import {
    fetchCronJobs,
    fetchDaemonSets,
    fetchDeployments,
    fetchEvents,
    fetchHPAs,
    fetchStatefulSets,
    restartWorkload,
    scaleWorkload,
    suspendCronJob,
    type ActionResponse,
    type CronJobsResponse,
    type DaemonSetsResponse,
    type DeploymentsResponse,
    type EventsResponse,
    type HPAResponse,
    type RestartableWorkload,
    type ScalableWorkload,
    type StatefulSetsResponse,
} from '@/api'
import { useClusterMutation, useClusterQuery } from './useClusterQuery'

export function useDeployments(namespace: string) {
    return useClusterQuery<DeploymentsResponse>({
        queryKey: ['deployments', namespace],
        queryFn: (signal) => fetchDeployments(namespace, signal),
    })
}

export function useStatefulSets(namespace: string) {
    return useClusterQuery<StatefulSetsResponse>({
        queryKey: ['statefulsets', namespace],
        queryFn: (signal) => fetchStatefulSets(namespace, signal),
    })
}

export function useDaemonSets(namespace: string) {
    return useClusterQuery<DaemonSetsResponse>({
        queryKey: ['daemonsets', namespace],
        queryFn: (signal) => fetchDaemonSets(namespace, signal),
    })
}

export function useCronJobs(namespace: string) {
    return useClusterQuery<CronJobsResponse>({
        queryKey: ['cronjobs', namespace],
        queryFn: (signal) => fetchCronJobs(namespace, signal),
    })
}

export function useHPAs(namespace: string) {
    return useClusterQuery<HPAResponse>({
        queryKey: ['hpas', namespace],
        queryFn: (signal) => fetchHPAs(namespace, signal),
    })
}

export function useEvents(namespace: string, fieldSelector?: string, options: { enabled?: boolean } = {}) {
    return useClusterQuery<EventsResponse>({
        queryKey: ['events', namespace, fieldSelector ?? ''],
        queryFn: (signal) => fetchEvents(namespace, fieldSelector, signal),
        enabled: options.enabled,
    })
}

/** List key for each workload kind, used to refresh the right table after a change. */
const LIST_KEY: Record<RestartableWorkload, string> = {
    deployment: 'deployments',
    statefulset: 'statefulsets',
    daemonset: 'daemonsets',
}

export interface WorkloadTarget {
    kind: RestartableWorkload
    namespace: string
    name: string
}

export function useRestartWorkload() {
    return useClusterMutation<ActionResponse, WorkloadTarget>({
        mutationFn: ({ kind, namespace, name }) => restartWorkload(kind, namespace, name),
        invalidates: ({ kind }) => [[LIST_KEY[kind]], ['pods']],
    })
}

export interface ScaleTarget {
    kind: ScalableWorkload
    namespace: string
    name: string
    replicas: number
}

export function useScaleWorkload() {
    return useClusterMutation<ActionResponse, ScaleTarget>({
        mutationFn: ({ kind, namespace, name, replicas }) => scaleWorkload(kind, namespace, name, replicas),
        invalidates: ({ kind }) => [[LIST_KEY[kind]], ['pods'], ['hpas']],
    })
}

export function useSuspendCronJob() {
    return useClusterMutation<ActionResponse, { namespace: string; name: string; suspend: boolean }>({
        mutationFn: ({ namespace, name, suspend }) => suspendCronJob(namespace, name, suspend),
        invalidates: [['cronjobs']],
    })
}
