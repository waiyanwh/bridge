import { describe, expect, it } from 'vitest'
import type { NetworkPolicyInfo } from '@/api'
import { podSelectorText, policyTypes } from './networkPolicyColumns'

const policy = (overrides: Partial<NetworkPolicyInfo>): NetworkPolicyInfo => ({
    name: 'policy',
    namespace: 'default',
    podSelector: '(all pods)',
    policyTypes: ['Ingress'],
    age: '1d',
    podSelectorDetail: {},
    ingressRules: [],
    egressRules: [],
    ...overrides,
})

describe('podSelectorText', () => {
    it('is the same for any order of the same labels', () => {
        expect(podSelectorText(policy({ podSelectorDetail: { matchLabels: { tier: 'api', app: 'checkout' } } }))).toBe('app=checkout, tier=api')
        expect(podSelectorText(policy({ podSelectorDetail: { matchLabels: { app: 'checkout', tier: 'api' } } }))).toBe('app=checkout, tier=api')
    })

    it('is empty when the policy selects every pod', () => {
        expect(podSelectorText(policy({}))).toBe('')
    })

    it('does not read a selector made of expressions as every pod', () => {
        // The API's own text says "(all pods)" here; it leaves expressions out.
        expect(podSelectorText(policy({
            podSelector: '(all pods)',
            podSelectorDetail: { matchExpressions: [{ key: 'app', operator: 'NotIn', values: ['web'] }] },
        }))).toBe('app NotIn [web]')
    })
})

describe('policyTypes', () => {
    it('lists Ingress before Egress', () => {
        expect(policyTypes(policy({ policyTypes: ['Egress', 'Ingress'] }))).toEqual(['Ingress', 'Egress'])
    })

    it('copes with a missing list', () => {
        expect(policyTypes(policy({ policyTypes: undefined as unknown as string[] }))).toEqual([])
    })
})
