import { describe, expect, it } from 'vitest'
import { compareQuantity, parseQuantity } from './quantity'

describe('parseQuantity', () => {
    it('reads binary suffixes as powers of two', () => {
        expect(parseQuantity('1Ki')).toBe(1024)
        expect(parseQuantity('500Mi')).toBe(500 * 2 ** 20)
        expect(parseQuantity('10Gi')).toBe(10 * 2 ** 30)
        expect(parseQuantity('1Ti')).toBe(2 ** 40)
        expect(parseQuantity('1Ei')).toBe(2 ** 60)
    })

    it('reads decimal suffixes as powers of ten', () => {
        expect(parseQuantity('100m')).toBeCloseTo(0.1)
        expect(parseQuantity('5k')).toBe(5000)
        expect(parseQuantity('2M')).toBe(2e6)
        expect(parseQuantity('1G')).toBe(1e9)
        expect(parseQuantity('1E')).toBe(1e18)
    })

    it('reads plain numbers, fractions and exponents', () => {
        expect(parseQuantity('1073741824')).toBe(2 ** 30)
        expect(parseQuantity('1.5Gi')).toBe(1.5 * 2 ** 30)
        expect(parseQuantity('.5Gi')).toBe(2 ** 29)
        expect(parseQuantity('12e6')).toBe(12e6)
        expect(parseQuantity('1E3')).toBe(1000)
        expect(parseQuantity(' 8Gi ')).toBe(8 * 2 ** 30)
    })

    it('returns null for text that is not a quantity', () => {
        expect(parseQuantity('')).toBeNull()
        expect(parseQuantity(undefined)).toBeNull()
        expect(parseQuantity(null)).toBeNull()
        expect(parseQuantity('ten gigabytes')).toBeNull()
        expect(parseQuantity('10 Gi')).toBeNull()
        expect(parseQuantity('10GB')).toBeNull()
        expect(parseQuantity('Gi')).toBeNull()
    })
})

describe('compareQuantity', () => {
    it('sorts sizes by amount, where text order would get it wrong', () => {
        const sizes = ['8Gi', '500Gi', '1Ti', '50Gi', '100Mi', '20Gi', '5Gi', '150Gi', '10Gi', '1788Gi', '5Ti']
        expect([...sizes].sort(compareQuantity)).toEqual([
            '100Mi', '5Gi', '8Gi', '10Gi', '20Gi', '50Gi', '150Gi', '500Gi', '1Ti', '1788Gi', '5Ti',
        ])
    })

    it('compares across binary and decimal units', () => {
        expect(compareQuantity('1G', '1Gi')).toBeLessThan(0)
        expect(compareQuantity('1024Mi', '1Gi')).toBe(0)
        expect(compareQuantity('2Gi', '1500Mi')).toBeGreaterThan(0)
    })

    it('puts missing and unreadable sizes first', () => {
        expect(['10Gi', '', '1Gi', 'unknown'].sort(compareQuantity)).toEqual(['', 'unknown', '1Gi', '10Gi'])
        expect(compareQuantity('', undefined)).toBe(0)
    })
})
