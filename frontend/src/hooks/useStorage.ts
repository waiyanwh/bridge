import {
    fetchPVCs,
    fetchPVs,
    fetchStorageClasses,
    type PVCsResponse,
    type PVsResponse,
    type StorageClassesResponse,
} from '@/api'
import { useClusterQuery } from './useClusterQuery'

export function usePVCs(namespace: string) {
    return useClusterQuery<PVCsResponse>({
        queryKey: ['pvcs', namespace],
        queryFn: (signal) => fetchPVCs(namespace, signal),
    })
}

export function usePVs() {
    return useClusterQuery<PVsResponse>({ queryKey: ['pvs'], queryFn: fetchPVs })
}

export function useStorageClasses() {
    return useClusterQuery<StorageClassesResponse>({ queryKey: ['storageclasses'], queryFn: fetchStorageClasses })
}
