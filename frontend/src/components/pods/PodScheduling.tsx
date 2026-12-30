import { Badge } from '@/components/ui/badge'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { selectorString } from '@/lib/format'
import type { AffinityRules, LabelSelectorRequirement, PodDetail, PodToleration } from '@/types'

/** `zone In [a, b]`, or `gpu Exists` for operators that take no values. */
function expressionText(expression: LabelSelectorRequirement): string {
    const values = expression.values?.length ? ` [${expression.values.join(', ')}]` : ''
    return `${expression.key} ${expression.operator}${values}`
}

/** The notation `kubectl describe` uses: `key=value:Effect`. */
function tolerationText(toleration: PodToleration): string {
    const key = toleration.key || '*'
    const value = toleration.operator === 'Exists' || !toleration.value ? '' : `=${toleration.value}`
    return `${key}${value}:${toleration.effect || 'all effects'}`
}

function Rule({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <li className="rounded-md border bg-muted/40 px-3 py-2">
            <p className="text-xs text-muted-foreground">{label}</p>
            <div className="mt-1 space-y-1 font-mono text-xs [overflow-wrap:anywhere]">{children}</div>
        </li>
    )
}

function PodAffinityRules({ rules }: { rules: AffinityRules }) {
    const terms = [
        ...(rules.required ?? []).map((term) => ({ term, label: 'Required' })),
        ...(rules.preferred ?? []).map((term) => ({ term, label: `Preferred, weight ${term.weight ?? 0}` })),
    ]
    return (
        <ul className="space-y-2">
            {terms.map(({ term, label }, index) => (
                <Rule key={index} label={label}>
                    <p>topologyKey: {term.topologyKey}</p>
                    {term.labelSelector && Object.keys(term.labelSelector).length > 0 ? (
                        <p>labels: {selectorString(term.labelSelector)}</p>
                    ) : null}
                    {term.matchExpressions?.map((expression, i) => <p key={i}>{expressionText(expression)}</p>)}
                    {term.namespaces?.length ? <p>namespaces: {term.namespaces.join(', ')}</p> : null}
                </Rule>
            ))}
        </ul>
    )
}

function hasRules(rules: AffinityRules | undefined): rules is AffinityRules {
    return Boolean(rules && ((rules.required?.length ?? 0) > 0 || (rules.preferred?.length ?? 0) > 0))
}

/** Everything that decides which node a pod may land on. */
export function PodScheduling({ pod }: { pod: PodDetail }) {
    const nodeAffinity = pod.affinity?.nodeAffinity
    const nodeTerms = [
        ...(nodeAffinity?.required ?? []).map((term) => ({ term, label: 'Required' })),
        ...(nodeAffinity?.preferred ?? []).map((term) => ({ term, label: `Preferred, weight ${term.weight ?? 0}` })),
    ].filter(({ term }) => (term.matchExpressions?.length ?? 0) > 0)
    const tolerations = pod.tolerations ?? []
    const spread = pod.topologySpreadConstraints ?? []

    return (
        <>
            <DetailSection title="Priority and scheduler">
                <DetailList>
                    <DetailItem label="QoS class">{pod.qosClass}</DetailItem>
                    <DetailItem label="Priority class" mono>{pod.priorityClassName}</DetailItem>
                    <DetailItem label="Priority">{pod.priority ?? 0}</DetailItem>
                    <DetailItem label="Scheduler" mono>{pod.schedulerName || 'default-scheduler'}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title="Node selector">
                <KeyValueList entries={pod.nodeSelector} emptyLabel="None. The pod can run on any node." />
            </DetailSection>

            <DetailSection title="Tolerations">
                {tolerations.length === 0 ? (
                    <p className="text-sm text-muted-foreground">None. The pod avoids every tainted node.</p>
                ) : (
                    <ul className="flex flex-wrap gap-1.5">
                        {tolerations.map((toleration, index) => (
                            <li key={index} className="max-w-full truncate rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs" title={tolerationText(toleration)}>
                                {tolerationText(toleration)}
                                {toleration.tolerationSeconds !== undefined ? (
                                    <span className="font-sans text-muted-foreground"> for {toleration.tolerationSeconds}s</span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </DetailSection>

            {nodeTerms.length > 0 ? (
                <DetailSection title="Node affinity">
                    <ul className="space-y-2">
                        {nodeTerms.map(({ term, label }, index) => (
                            <Rule key={index} label={label}>
                                {term.matchExpressions?.map((expression, i) => <p key={i}>{expressionText(expression)}</p>)}
                            </Rule>
                        ))}
                    </ul>
                </DetailSection>
            ) : null}

            {hasRules(pod.affinity?.podAffinity) ? (
                <DetailSection title="Pod affinity (runs near)">
                    <PodAffinityRules rules={pod.affinity.podAffinity} />
                </DetailSection>
            ) : null}

            {hasRules(pod.affinity?.podAntiAffinity) ? (
                <DetailSection title="Pod anti-affinity (keeps away from)">
                    <PodAffinityRules rules={pod.affinity.podAntiAffinity} />
                </DetailSection>
            ) : null}

            <DetailSection title="Topology spread">
                {spread.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No constraints.</p>
                ) : (
                    <ul className="space-y-2">
                        {spread.map((constraint, index) => (
                            <li key={index} className="rounded-md border bg-muted/40 px-3 py-2">
                                <DetailList className="text-[0.8125rem]">
                                    <DetailItem label="Topology key" mono>{constraint.topologyKey}</DetailItem>
                                    <DetailItem label="Max skew">{constraint.maxSkew}</DetailItem>
                                    <DetailItem label="If it can't be met">
                                        <Badge variant={constraint.whenUnsatisfiable === 'DoNotSchedule' ? 'warning' : 'secondary'}>
                                            {constraint.whenUnsatisfiable}
                                        </Badge>
                                    </DetailItem>
                                    {constraint.labelSelector && Object.keys(constraint.labelSelector).length > 0 ? (
                                        <DetailItem label="Selector" mono>{selectorString(constraint.labelSelector)}</DetailItem>
                                    ) : null}
                                </DetailList>
                            </li>
                        ))}
                    </ul>
                )}
            </DetailSection>
        </>
    )
}
