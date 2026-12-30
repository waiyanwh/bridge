import { describe, expect, it } from 'vitest'
import { forwardablePorts } from './servicePorts'

const port = (number: number, protocol = 'TCP') => ({ port: number, protocol, targetPort: String(number) })

describe('forwardablePorts', () => {
    it('keeps each TCP port once, in the order declared', () => {
        expect(forwardablePorts([port(53, 'UDP'), port(53), port(9153)])).toEqual([53, 9153])
        expect(forwardablePorts([port(443), port(80), port(443)])).toEqual([443, 80])
    })

    it('leaves out ports a port forward cannot carry', () => {
        expect(forwardablePorts([port(6831, 'UDP'), port(4317, 'SCTP')])).toEqual([])
    })

    it('copes with a missing list', () => {
        expect(forwardablePorts(undefined)).toEqual([])
        expect(forwardablePorts(null)).toEqual([])
    })
})
