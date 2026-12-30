import { describe, expect, it } from 'vitest'
import { endpointStatus } from './serviceEndpoints'

const selector = { app: 'web' }

describe('endpointStatus', () => {
    it('claims nothing when the counts are unknown', () => {
        expect(endpointStatus({ selector })).toBeNull()
    })

    it('grades by how many endpoints are ready', () => {
        expect(endpointStatus({ selector, endpoints: { ready: 1, notReady: 0 } })).toEqual({ tone: 'success', label: '1 endpoint ready' })
        expect(endpointStatus({ selector, endpoints: { ready: 2, notReady: 1 } })).toMatchObject({ tone: 'warning', label: '2 of 3 endpoints ready' })
        expect(endpointStatus({ selector, endpoints: { ready: 0, notReady: 1 } })).toMatchObject({ tone: 'danger', label: '0 of 1 endpoint ready' })
    })

    it('blames the selector for no endpoints only when there is one', () => {
        expect(endpointStatus({ selector, endpoints: { ready: 0, notReady: 0 } })?.hint).toContain('selector')
        expect(endpointStatus({ endpoints: { ready: 0, notReady: 0 } })?.hint).not.toContain('selector')
    })
})
