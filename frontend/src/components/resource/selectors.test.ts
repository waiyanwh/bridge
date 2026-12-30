import { describe, expect, it } from 'vitest'
import { selectorTerms } from './selectors'

describe('selectorTerms', () => {
    it('is empty for a selector that matches everything', () => {
        expect(selectorTerms(undefined)).toEqual([])
        expect(selectorTerms({})).toEqual([])
        expect(selectorTerms({ matchLabels: {}, matchExpressions: [] })).toEqual([])
    })

    it('lists labels by key, then expressions', () => {
        expect(selectorTerms({
            matchLabels: { tier: 'api', app: 'web', canary: '' },
            matchExpressions: [
                { key: 'env', operator: 'In', values: ['prod', 'stage'] },
                { key: 'legacy', operator: 'DoesNotExist' },
            ],
        })).toEqual(['app=web', 'canary=', 'tier=api', 'env In [prod, stage]', 'legacy DoesNotExist'])
    })
})
