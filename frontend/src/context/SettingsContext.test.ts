import { describe, expect, it } from 'vitest'
import { parseRefreshInterval } from './SettingsContext'

describe('parseRefreshInterval', () => {
    it('uses the default when nothing usable is stored', () => {
        for (const saved of [null, '', '  ', 'abc', '-1', 'Infinity']) {
            expect(parseRefreshInterval(saved)).toBe(10000)
        }
    })

    it('keeps a stored choice, including off', () => {
        expect(parseRefreshInterval('0')).toBe(0)
        expect(parseRefreshInterval('5000')).toBe(5000)
    })
})
