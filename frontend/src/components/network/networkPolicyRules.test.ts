import { describe, expect, it } from 'vitest'
import type { NetworkPolicyInfo } from '@/api'
import { directionEffect, peerLines, portLabel } from './networkPolicyRules'

const policy = (overrides: Partial<NetworkPolicyInfo>): NetworkPolicyInfo => ({
    name: 'policy', namespace: 'default', podSelector: '(all pods)', policyTypes: ['Ingress'], age: '1d',
    podSelectorDetail: {}, ingressRules: [], egressRules: [], ...overrides,
})

describe('directionEffect', () => {
    it('reads no rules as deny all only in a direction the policy names', () => {
        expect(directionEffect(policy({}), 'Ingress')).toBe('deny-all')
        expect(directionEffect(policy({}), 'Egress')).toBe('open')
    })

    it('reads a rule without peers and ports as allow all', () => {
        expect(directionEffect(policy({ ingressRules: [{ peers: [], ports: [] }] }), 'Ingress')).toBe('allow-all')
    })

    it('is restricted when a rule limits peers or ports', () => {
        const ports = [{ protocol: 'TCP', port: '443' }]
        expect(directionEffect(policy({ ingressRules: [{ peers: [], ports }] }), 'Ingress')).toBe('restricted')
        expect(directionEffect(policy({ ingressRules: [{ peers: [{ podSelector: {} }], ports: [] }] }), 'Ingress')).toBe('restricted')
    })
})

describe('peerLines', () => {
    const web = { matchLabels: { app: 'web' } }
    const team = { matchLabels: { team: 'a' } }
    const ownNamespace = { label: 'Namespaces', text: "Only this policy's namespace" }

    it('keeps pods without a namespace selector to the own namespace', () => {
        expect(peerLines({ podSelector: web })).toEqual([{ label: 'Pods', selector: web }, ownNamespace])
        expect(peerLines({ podSelector: {} })).toEqual([{ label: 'Pods', text: 'All pods' }, ownNamespace])
    })

    it('reads a namespace selector as all pods of the namespaces, unless pods are selected too', () => {
        expect(peerLines({ namespaceSelector: team })).toEqual([{ label: 'Pods', text: 'All pods' }, { label: 'Namespaces', selector: team }])
        expect(peerLines({ namespaceSelector: {} })).toEqual([{ label: 'Pods', text: 'All pods' }, { label: 'Namespaces', text: 'All namespaces' }])
        expect(peerLines({ podSelector: web, namespaceSelector: team })).toEqual([{ label: 'Pods', selector: web }, { label: 'Namespaces', selector: team }])
    })

    it('lists an address range and what is cut out of it', () => {
        expect(peerLines({ ipBlock: { cidr: '10.0.0.0/8' } })).toEqual([{ label: 'Addresses', ranges: ['10.0.0.0/8'] }])
        expect(peerLines({ ipBlock: { cidr: '10.0.0.0/8', except: ['10.1.0.0/16'] } })).toEqual([
            { label: 'Addresses', ranges: ['10.0.0.0/8'] },
            { label: 'Except', ranges: ['10.1.0.0/16'] },
        ])
    })

    it('does not guess at a peer it cannot read', () => {
        expect(peerLines({})).toHaveLength(1)
        expect(peerLines({})[0].text).toContain('does not know')
    })
})

describe('portLabel', () => {
    it('writes single ports, names, ranges and whole protocols', () => {
        expect(portLabel({ protocol: 'TCP', port: '443' })).toBe('TCP 443')
        expect(portLabel({ protocol: 'TCP', port: 'metrics' })).toBe('TCP metrics')
        expect(portLabel({ protocol: 'TCP', port: '8000', endPort: 8100 })).toBe('TCP 8000–8100')
        expect(portLabel({ protocol: 'UDP' })).toBe('Every UDP port')
    })
})
