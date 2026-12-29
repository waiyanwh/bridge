import { describe, expect, it } from 'vitest'
import { byteLength, formatBytes, sortedKeys } from './bytes'

describe('bytes', () => {
    it('measures UTF-8 bytes', () => {
        expect(byteLength('abc')).toBe(3)
        expect(byteLength('é€😀')).toBe(9)
    })

    it('uses binary units', () => {
        expect(formatBytes(0)).toBe('0 B')
        expect(formatBytes(1023)).toBe('1023 B')
        expect(formatBytes(1536)).toBe('1.5 KiB')
        expect(formatBytes(400 * 1024)).toBe('400 KiB')
    })

    it('sorts keys without changing the input', () => {
        const keys = ['b10', 'b2', 'a']
        expect(sortedKeys(keys)).toEqual(['a', 'b2', 'b10'])
        expect(keys).toEqual(['b10', 'b2', 'a'])
        expect(sortedKeys(null)).toEqual([])
    })
})
