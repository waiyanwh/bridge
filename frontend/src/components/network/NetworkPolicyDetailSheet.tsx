import { ShieldCheck } from 'lucide-react'
import type { NetworkPolicyInfo, NetworkPolicyRule } from '@/api'
import { Capped, ResourceSheet, SelectorTerms, SheetSections, selectorTerms } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { policyTypes } from './networkPolicyColumns'
import {
    directionEffect,
    directionRules,
    peerLines,
    portLabel,
    type DirectionEffect,
    type PeerLine,
    type PolicyDirection,
} from './networkPolicyRules'

interface NetworkPolicyDetailSheetProps {
    policy: NetworkPolicyInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The policy has left the list. */
    isGone?: boolean
}

interface Direction {
    type: PolicyDirection
    label: string
    /** The side a rule's peers are on. */
    peerLabel: string
    effects: Record<DirectionEffect, string>
}

/** The two directions a policy can restrict, in the words of someone reading a firewall rule. */
const DIRECTIONS: Direction[] = [
    {
        type: 'Ingress',
        label: 'Incoming traffic',
        peerLabel: 'From',
        effects: {
            open: 'This policy does not limit connections to these pods.',
            'deny-all': 'Denies all incoming traffic. This policy has no incoming rules, so connections to these pods are blocked unless another policy that selects the same pods allows them.',
            'allow-all': 'Allows all incoming traffic. A rule that names no peers and no ports matches every connection to these pods.',
            restricted: 'Connections to these pods are blocked unless one of these rules, or another policy that selects the same pods, allows them.',
        },
    },
    {
        type: 'Egress',
        label: 'Outgoing traffic',
        peerLabel: 'To',
        effects: {
            open: 'This policy does not limit connections from these pods.',
            'deny-all': 'Denies all outgoing traffic. This policy has no outgoing rules, so connections from these pods are blocked unless another policy that selects the same pods allows them.',
            'allow-all': 'Allows all outgoing traffic. A rule that names no peers and no ports matches every connection from these pods.',
            restricted: 'Connections from these pods are blocked unless one of these rules, or another policy that selects the same pods, allows them.',
        },
    },
]

const EFFECT_LABEL: Record<DirectionEffect, string> = {
    open: 'Not restricted',
    'deny-all': 'Deny all',
    'allow-all': 'Allow all',
    restricted: 'Restricted',
}

export function NetworkPolicyDetailSheet({ policy, open, onOpenChange, isGone = false }: NetworkPolicyDetailSheetProps) {
    if (!policy) return null
    const conditions = selectorTerms(policy.podSelectorDetail).length

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Network policy"
            icon={ShieldCheck}
            name={policy.name}
            namespace={policy.namespace}
            yaml={{ resourceType: 'networkpolicies' }}
            isGone={isGone}
        >
            <SheetSections key={`${policy.namespace}/${policy.name}`}>
                <DetailSection title="Applies to">
                    {conditions === 0 ? (
                        <p className="text-sm [overflow-wrap:anywhere]">
                            All pods in the namespace <span className="font-mono text-[0.8125rem]">{policy.namespace}</span>.
                            The selector is empty.
                        </p>
                    ) : (
                        <>
                            <SelectorTerms selector={policy.podSelectorDetail} />
                            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                                Pods in <span className="font-mono text-[0.8125rem]">{policy.namespace}</span> that match{' '}
                                {conditions === 1 ? 'this condition' : 'all of these conditions'}.
                            </p>
                        </>
                    )}
                </DetailSection>

                {DIRECTIONS.map((direction) => <DirectionSection key={direction.type} direction={direction} policy={policy} />)}

                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Policy types">{policyTypes(policy).join(', ')}</DetailItem>
                        <DetailItem label="Age">{policy.age}</DetailItem>
                    </DetailList>
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}

const RULE_NOUN = { one: 'rule', other: 'rules' }
const PEER_NOUN = { one: 'peer', other: 'peers' }
const PORT_NOUN = { one: 'port', other: 'ports' }
const RANGE_NOUN = { one: 'range', other: 'ranges' }
/** Rendered at first; an allow list of address ranges can run to hundreds. */
const INITIAL_RULES = 10
const INITIAL_PEERS = 10
const INITIAL_PORTS = 20
const INITIAL_RANGES = 20

function DirectionSection({ direction, policy }: { direction: Direction; policy: NetworkPolicyInfo }) {
    const effect = directionEffect(policy, direction.type)
    const rules = effect === 'open' ? [] : directionRules(policy, direction.type)
    return (
        <DetailSection
            title={direction.label}
            action={<Badge variant={effect === 'open' ? 'outline' : 'secondary'} className="shrink-0">{EFFECT_LABEL[effect]}</Badge>}
        >
            <p className="text-sm text-muted-foreground">{direction.effects[effect]}</p>
            {rules.length > 0 ? (
                <Capped items={rules} limit={INITIAL_RULES} noun={RULE_NOUN}>
                    {(visible) => (
                        <ol className="divide-y rounded-md border bg-surface">
                            {visible.map((rule, index) => <Rule key={index} rule={rule} direction={direction} />)}
                        </ol>
                    )}
                </Capped>
            ) : null}
        </DetailSection>
    )
}

function Rule({ rule, direction }: { rule: NetworkPolicyRule; direction: Direction }) {
    return (
        <li className="px-3 py-2.5">
            <dl className="grid grid-cols-[3rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5 text-xs">
                <dt className="text-muted-foreground">{direction.peerLabel}</dt>
                <dd className="min-w-0">
                    {rule.peers.length > 0 ? (
                        <Capped items={rule.peers} limit={INITIAL_PEERS} noun={PEER_NOUN}>
                            {(visible) => (
                                <ul className="space-y-2">
                                    {visible.map((peer, index) => (
                                        <li key={index} className="space-y-1">
                                            {index > 0 ? <p className="text-muted-foreground">or</p> : null}
                                            {peerLines(peer).map((line) => <PeerRow key={line.label} line={line} />)}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Capped>
                    ) : 'Anywhere'}
                </dd>
                <dt className="text-muted-foreground">Ports</dt>
                <dd className="min-w-0">
                    {rule.ports.length > 0 ? (
                        <Capped items={rule.ports} limit={INITIAL_PORTS} noun={PORT_NOUN}>
                            {(visible) => <Chips values={visible.map(portLabel)} />}
                        </Capped>
                    ) : 'Every port'}
                </dd>
            </dl>
        </li>
    )
}

function PeerRow({ line }: { line: PeerLine }) {
    return (
        <div className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-baseline gap-x-2">
            <span className="text-muted-foreground">{line.label}</span>
            <div className="min-w-0">
                {line.selector ? <SelectorTerms selector={line.selector} /> : null}
                {line.text}
                {line.ranges ? (
                    <Capped items={line.ranges} limit={INITIAL_RANGES} noun={RANGE_NOUN}>
                        {(visible) => <Chips values={visible} />}
                    </Capped>
                ) : null}
            </div>
        </div>
    )
}

function Chips({ values }: { values: string[] }) {
    return (
        <ul className="flex flex-wrap gap-1.5">
            {values.map((value, index) => (
                <li key={`${value}-${index}`} className="max-w-full rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere]">
                    {value}
                </li>
            ))}
        </ul>
    )
}
