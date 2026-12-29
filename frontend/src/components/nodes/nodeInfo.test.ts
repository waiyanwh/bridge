import { describe, expect, it } from 'vitest'
import type { NodeInfo } from '@/types'
import { conditionTone, cpuUsage, formatCores, formatMemory, memoryUsage, nodeRoles, nodeStatus, podUsagePercent, taintText } from './nodeInfo'

const node = (overrides: Partial<NodeInfo> = {}): NodeInfo => ({
    name: 'node-1', status: 'Ready', role: 'worker', version: 'v1.31.2', labels: {}, annotations: {}, taints: [], unschedulable: false, conditions: [],
    cpuCapacity: 4000, cpuAllocatable: 3920, memoryCapacity: 8 * 1024 ** 3, memoryAllocatable: 7 * 1024 ** 3,
    podsCapacity: 110, podsAllocatable: 110, podCount: 11, age: '3d', osImage: '', kernelVersion: '', containerRuntime: '', architecture: 'amd64',
    ...overrides,
})
const cordon = { key: 'node.kubernetes.io/unschedulable', value: '', effect: 'NoSchedule' }

describe('nodeStatus', () => {
    it('tells healthy, cordoned and failing nodes apart', () => {
        expect(nodeStatus(node())).toEqual({ label: 'Ready', tone: 'success' })
        expect(nodeStatus(node({ unschedulable: true }))).toEqual({ label: 'Ready, cordoned', tone: 'warning' })
        expect(nodeStatus(node({ status: 'NotReady', unschedulable: true }))).toEqual({ label: 'NotReady, cordoned', tone: 'danger' })
        expect(nodeStatus(node({ status: '' }))).toEqual({ label: 'Unknown', tone: 'warning' })
        // Anyone can put this taint on a node; only the node's own field says it is cordoned.
        expect(nodeStatus(node({ taints: [cordon] })).label).toBe('Ready')
    })
})

describe('nodeRoles', () => {
    it('reads every role label and falls back to the role of the API', () => {
        expect(nodeRoles(node({ labels: { 'node-role.kubernetes.io/etcd': '', 'node-role.kubernetes.io/control-plane': '' } }))).toEqual(['control-plane', 'etcd'])
        expect(nodeRoles(node())).toEqual(['worker'])
    })
})

describe('conditionTone', () => {
    it.each([
        ['Ready', 'True', 'success'],
        ['Ready', 'False', 'danger'],
        ['Ready', 'Unknown', 'warning'],
        ['NetworkingReady', 'True', 'success'],
        ['StorageReady', 'False', 'danger'],
        ['MemoryPressure', 'False', 'success'],
        ['DiskPressure', 'True', 'danger'],
        ['ContainerRuntimeNotReady', 'True', 'danger'],
    ])('%s=%s is %s', (type, status, tone) => {
        expect(conditionTone({ type, status })).toBe(tone)
    })
})

describe('formatting', () => {
    it('prints quantities and taints the way Kubernetes users read them', () => {
        expect(formatCores(3920)).toBe('3.92')
        expect(formatMemory(16393469952)).toBe('15.3 GiB')
        expect(formatMemory(512 * 1024 ** 2)).toBe('512 MiB')
        expect(taintText(cordon)).toBe('node.kubernetes.io/unschedulable:NoSchedule')
        expect(taintText({ key: 'team', value: 'ml', effect: 'NoExecute' })).toBe('team=ml:NoExecute')
    })

    it('caps pod usage and reports none without a limit', () => {
        expect(podUsagePercent(node())).toBe(10)
        expect(podUsagePercent(node({ podCount: 200 }))).toBe(100)
        expect(podUsagePercent(node({ podsAllocatable: 0 }))).toBeNull()
        expect(podUsagePercent(node({ podCount: undefined }))).toBeNull()
    })

    it('reports usage only when it was measured', () => {
        expect(cpuUsage(node())).toBeNull()
        expect(memoryUsage(node())).toBeNull()
        expect(cpuUsage(node({ cpuUsage: 1500, cpuUsagePercent: 38 }))).toEqual({ text: '1.5 of 4 cores in use', percent: 38 })
        expect(memoryUsage(node({ memoryUsage: 2 * 1024 ** 3, memoryUsagePercent: 25 }))).toEqual({ text: '2 GiB of 8 GiB in use', percent: 25 })
    })
})
