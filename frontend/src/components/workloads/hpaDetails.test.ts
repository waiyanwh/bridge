import { describe, expect, it } from 'vitest'
import type { HPAMetric } from '@/api'
import { conditionLabel, conditionTone, metricReading, metricSource, quantityText, scalingRuleLines } from './hpaDetails'

const metric = (overrides: Partial<HPAMetric>): HPAMetric => ({
    type: 'Resource', name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 }, ...overrides,
})

describe('metricSource', () => {
    it('names the container and the object', () => {
        expect(metricSource(metric({ type: 'ContainerResource', container: 'app' }))).toBe('Resource usage of the container app')
        expect(metricSource(metric({ type: 'Object', object: 'Ingress/web' }))).toBe('Metric of Ingress/web')
        expect(metricSource(metric({ type: 'SomethingNew' }))).toBe('SomethingNew')
    })
})

describe('quantityText', () => {
    it('turns thousandths into numbers from one up', () => {
        expect(quantityText('500m', false)).toBe('500m')
        expect(quantityText('41500m', false)).toBe('41.5')
        expect(quantityText('1240', false)).toBe('1,240')
    })

    it('reads memory in bytes or thousandths of bytes as mebibytes', () => {
        expect(quantityText('1181116006400m', true)).toBe('1,126Mi')
        expect(quantityText('536870912', true)).toBe('512Mi')
        expect(quantityText('0', true)).toBe('0')
    })

    it('leaves quantities with a unit alone', () => {
        expect(quantityText('1536Mi', true)).toBe('1536Mi')
        expect(quantityText('2k', false)).toBe('2k')
        expect(quantityText('1.5', false)).toBe('1.5')
    })
})

describe('metricReading', () => {
    it('grades percentages', () => {
        expect(metricReading(metric({ current: { averageUtilization: 70, averageValue: '70m' } }))).toEqual({ tone: 'success', label: '70%, target 70%' })
        expect(metricReading(metric({ current: { averageUtilization: 187 } }))).toEqual({ tone: 'warning', label: '187%, above the 70% target' })
        expect(metricReading(metric({ current: { averageUtilization: 0 } })).label).toBe('0%, target 70%')
    })

    it('shows quantities without judging them', () => {
        expect(metricReading(metric({ type: 'Pods', target: { type: 'AverageValue', averageValue: '2' }, current: { averageValue: '500m' } })))
            .toEqual({ tone: 'neutral', label: '500m per pod, target 2 per pod' })
        expect(metricReading(metric({ type: 'Object', target: { type: 'Value', value: '2k' }, current: { value: '3k' } })))
            .toEqual({ tone: 'neutral', label: '3k, target 2k' })
    })

    it('says so when there is no reading', () => {
        expect(metricReading(metric({}))).toEqual({ tone: 'neutral', label: 'No reading, target 70%' })
        expect(metricReading(metric({ current: { averageValue: '70m' } })).label).toBe('No reading, target 70%')
        expect(metricReading(metric({ target: { type: '' } })).label).toBe('No reading')
    })
})

describe('conditions', () => {
    it('warns only when scaling does not work', () => {
        expect(conditionTone({ type: 'ScalingActive', status: 'False', reason: 'FailedGetResourceMetric' })).toBe('warning')
        expect(conditionTone({ type: 'ScalingActive', status: 'False', reason: 'ScalingDisabled' })).toBe('neutral')
        expect(conditionTone({ type: 'ScalingLimited', status: 'True', reason: 'TooManyReplicas' })).toBe('neutral')
        expect(conditionTone({ type: 'AbleToScale', status: 'Unknown' })).toBe('neutral')
        expect(conditionTone({ type: 'AbleToScale', status: 'True' })).toBe('success')
    })

    it('keeps the raw name of a condition it does not know', () => {
        expect(conditionLabel({ type: 'ScalingActive', status: 'False' })).toBe('Scaling not active')
        expect(conditionLabel({ type: 'AbleToScale', status: 'Unknown' })).toBe('AbleToScale: Unknown')
        expect(conditionLabel({ type: 'New', status: 'True' })).toBe('New: True')
    })
})

describe('scalingRuleLines', () => {
    it('reads unset rules as the defaults', () => {
        expect(scalingRuleLines(undefined, 'up')).toEqual(['Kubernetes defaults'])
        expect(scalingRuleLines({}, 'up')).toEqual(['Kubernetes defaults'])
    })

    it('says which of several limits counts', () => {
        const policies = [{ type: 'Percent', value: 100, periodSeconds: 15 }, { type: 'Pods', value: 1, periodSeconds: 60 }]
        expect(scalingRuleLines({ policies, selectPolicy: 'Max', stabilizationWindowSeconds: 0 }, 'up')).toEqual([
            'Up to 100% of the pods every 15 seconds',
            'Up to 1 pod every 60 seconds',
            'The limit that allows the largest change applies.',
            'Acts at once, without a stabilization window',
        ])
        expect(scalingRuleLines({ policies, selectPolicy: 'Min' }, 'down')).toContain('The limit that allows the smallest change applies.')
    })

    it('reads a disabled direction as never', () => {
        expect(scalingRuleLines({ selectPolicy: 'Disabled', policies: [{ type: 'Pods', value: 4, periodSeconds: 60 }] }, 'down'))
            .toEqual(['Disabled. The autoscaler never scales down.'])
    })
})
