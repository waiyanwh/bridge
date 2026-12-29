import type { LabelSelectorInfo, NetworkPolicyInfo, NetworkPolicyPeer, NetworkPolicyPort } from '@/api'
import { selectorTerms } from '@/components/resource/selectors'

export type PolicyDirection = 'Ingress' | 'Egress'

export const directionRules = (policy: NetworkPolicyInfo, direction: PolicyDirection) =>
    (direction === 'Ingress' ? policy.ingressRules : policy.egressRules) ?? []

/**
 * What a policy does to one direction of traffic. The difference between the first two is the
 * one that matters most: no rules means "deny all" only where the policy types name the direction.
 */
export type DirectionEffect =
    /** The policy does not concern this direction. */
    | 'open'
    /** No rule: nothing is allowed. */
    | 'deny-all'
    /** A rule without peers and ports: everything is allowed. */
    | 'allow-all'
    /** Only what the rules list is allowed. */
    | 'restricted'

export function directionEffect(policy: NetworkPolicyInfo, direction: PolicyDirection): DirectionEffect {
    if (!policy.policyTypes?.includes(direction)) return 'open'
    const rules = directionRules(policy, direction)
    if (rules.length === 0) return 'deny-all'
    return rules.some((rule) => rule.peers.length === 0 && rule.ports.length === 0) ? 'allow-all' : 'restricted'
}

/** One line about a peer: a selector to show as chips, plain words, or address ranges. */
export interface PeerLine {
    label: string
    selector?: LabelSelectorInfo
    text?: string
    ranges?: string[]
}

/** Who a peer is. Empty selectors match everything and absent ones do not apply, so each case is spelled out. */
export function peerLines({ podSelector, namespaceSelector, ipBlock }: NetworkPolicyPeer): PeerLine[] {
    if (ipBlock) {
        return [
            { label: 'Addresses', ranges: [ipBlock.cidr] },
            ...(ipBlock.except?.length ? [{ label: 'Except', ranges: ipBlock.except }] : []),
        ]
    }
    if (!podSelector && !namespaceSelector) return [{ label: 'Peer', text: 'Of a kind Bridge does not know. Edit YAML shows it.' }]

    const line = (label: string, selector: LabelSelectorInfo | undefined, all: string): PeerLine =>
        (selectorTerms(selector).length > 0 ? { label, selector } : { label, text: all })
    return [
        line('Pods', podSelector, 'All pods'),
        namespaceSelector
            ? line('Namespaces', namespaceSelector, 'All namespaces')
            : { label: 'Namespaces', text: "Only this policy's namespace" },
    ]
}

/** `TCP 443`, `TCP 8000–8100`, or `Every UDP port`. */
export function portLabel({ protocol, port, endPort }: NetworkPolicyPort): string {
    if (!port) return `Every ${protocol} port`
    return endPort ? `${protocol} ${port}–${endPort}` : `${protocol} ${port}`
}
