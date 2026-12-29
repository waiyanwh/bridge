import { describe, expect, it } from 'vitest'
import type { HPAInfo } from '@/api'
import { hpaReplicaStatus } from './hpaColumns'

const hpa = (minReplicas: number, maxReplicas: number, currentReplicas: number, desiredReplicas = currentReplicas): HPAInfo => ({
    name: 'web', namespace: 'default', targetKind: 'Deployment', targetRef: 'web', utilization: '-', age: '1d', metrics: [], conditions: [],
    minReplicas, maxReplicas, currentReplicas, desiredReplicas,
})

describe('hpaReplicaStatus', () => {
    it('warns at the maximum', () => {
        expect(hpaReplicaStatus(hpa(1, 5, 5))).toMatchObject({ tone: 'warning', label: '5, at max' })
        expect(hpaReplicaStatus(hpa(1, 5, 2))).toMatchObject({ tone: 'success', label: '2' })
    })

    it('does not warn when equal limits pin the count', () => {
        expect(hpaReplicaStatus(hpa(3, 3, 3))).toMatchObject({ tone: 'success', label: '3, fixed' })
    })

    it('still reports a pinned autoscaler that is off its count', () => {
        expect(hpaReplicaStatus(hpa(3, 3, 1, 3))).toMatchObject({ tone: 'info', label: '1, scaling to 3' })
        expect(hpaReplicaStatus(hpa(3, 3, 4, 4))).toMatchObject({ tone: 'warning' })
        expect(hpaReplicaStatus(hpa(3, 3, 0))).toMatchObject({ tone: 'neutral', label: '0' })
    })
})
