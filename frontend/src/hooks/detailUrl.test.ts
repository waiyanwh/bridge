import { describe, expect, it } from 'vitest'
import { readOrigin, withOrigin, withParam } from './detailUrl'

describe('withParam', () => {
    it('sets and removes one parameter and leaves the others', () => {
        expect(withParam('', 'open', 'payments/api')).toBe('?open=payments/api')
        expect(withParam('?group=cert-manager.io&open=a', 'open', 'b')).toBe('?group=cert-manager.io&open=b')
        expect(withParam('?group=cert-manager.io&open=a', 'open', null)).toBe('?group=cert-manager.io')
        expect(withParam('?open=a', 'open', null)).toBe('')
    })

    it('keeps keys with special characters intact', () => {
        const key = 'default/web&x=1#2 ü+/?'
        expect(new URLSearchParams(withParam('', 'open', key)).get('open')).toBe(key)
    })
})

describe('history entry state', () => {
    const origin = { context: 'prod', namespace: 'payments', pushed: 'open' }

    it('is read back as written, next to other state', () => {
        const state = withOrigin({ other: 1 }, origin)
        expect(state).toMatchObject({ other: 1 })
        expect(readOrigin(state)).toEqual(origin)
        expect(readOrigin(withOrigin(null, { ...origin, pushed: null }))).toEqual({ ...origin, pushed: null })
    })

    it('is null for entries that do not carry it', () => {
        for (const state of [null, undefined, 'text', {}, { detail: null }, { detail: { context: 'prod' } }]) expect(readOrigin(state)).toBeNull()
    })
})
