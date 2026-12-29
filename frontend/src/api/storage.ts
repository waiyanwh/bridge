import { request } from './client'

export interface PVCInfo {
    name: string
    namespace: string
    status: string
    capacity: string
    accessModes: string[]
    storageClass: string
    volumeName: string
    age: string
}

export interface PVInfo {
    name: string
    capacity: string
    accessModes: string[]
    reclaimPolicy: string
    status: string
    claim: string
    storageClass: string
    age: string
}

export interface StorageClassInfo {
    name: string
    provisioner: string
    reclaimPolicy: string
    volumeBinding: string
    allowExpansion: boolean
    isDefault: boolean
    age: string
}

export interface PVCsResponse {
    pvcs: PVCInfo[]
    namespace: string
    count: number
}

export interface PVsResponse {
    pvs: PVInfo[]
    count: number
}

export interface StorageClassesResponse {
    storageClasses: StorageClassInfo[]
    count: number
}

export function fetchPVCs(namespace: string = 'default', signal?: AbortSignal): Promise<PVCsResponse> {
    return request('/pvcs', { query: { namespace }, signal, fallback: "Couldn't load volume claims." })
}

export function fetchPVs(signal?: AbortSignal): Promise<PVsResponse> {
    return request('/pvs', { signal, fallback: "Couldn't load persistent volumes." })
}

export function fetchStorageClasses(signal?: AbortSignal): Promise<StorageClassesResponse> {
    return request('/storageclasses', { signal, fallback: "Couldn't load storage classes." })
}
