import { TrendingUp } from 'lucide-react'
import type { HPACondition, HPAInfo, HPAMetric, HPAScalingRules } from '@/api'
import { ResourceEvents } from '@/components/events'
import { Capped, ResourceSheet, SelectorTerms, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { StatusDot } from '@/components/ui/status-dot'
import { formatNumber } from '@/lib/format'
import { conditionLabel, conditionTone, metricReading, metricSource, scalingRuleLines } from './hpaDetails'
import { hpaReplicaStatus, hpaUtilization, ScaleTarget } from './hpaColumns'

interface HPADetailSheetProps {
    hpa: HPAInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The autoscaler has left the list. */
    isGone?: boolean
}

export function HPADetailSheet({ hpa, open, onOpenChange, isGone = false }: HPADetailSheetProps) {
    if (!hpa) return null
    const { name, namespace } = hpa
    const replicas = hpaReplicaStatus(hpa)
    const utilization = hpaUtilization(hpa)

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections key={`${namespace}/${name}`}>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Scales">
                                <ScaleTarget hpa={hpa} />
                            </DetailItem>
                            <DetailItem label="Age">{hpa.age}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title="Replicas">
                        <DetailList className="tabular-nums">
                            <DetailItem label="Current">{formatNumber(hpa.currentReplicas)}</DetailItem>
                            <DetailItem label="Desired">{formatNumber(hpa.desiredReplicas)}</DetailItem>
                            <DetailItem label="Minimum">{formatNumber(hpa.minReplicas)}</DetailItem>
                            <DetailItem label="Maximum">{formatNumber(hpa.maxReplicas)}</DetailItem>
                        </DetailList>
                    </DetailSection>
                    <DetailSection title={hpa.metrics.length > 0 ? `Metrics (${hpa.metrics.length})` : 'Metrics'}>
                        <Metrics metrics={hpa.metrics} />
                    </DetailSection>
                    <DetailSection title="Conditions">
                        <Conditions conditions={hpa.conditions} />
                    </DetailSection>
                    <DetailSection title="Scaling speed">
                        {hpa.behavior ? (
                            <DetailList>
                                <DetailItem label="Scale up"><ScalingRules rules={hpa.behavior.scaleUp} direction="up" /></DetailItem>
                                <DetailItem label="Scale down"><ScalingRules rules={hpa.behavior.scaleDown} direction="down" /></DetailItem>
                            </DetailList>
                        ) : (
                            <p className="text-sm text-muted-foreground">No limits are set. The defaults of Kubernetes apply.</p>
                        )}
                    </DetailSection>
                </SheetSections>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="HorizontalPodAutoscaler" name={name} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Autoscaler"
            icon={TrendingUp}
            name={name}
            namespace={namespace}
            status={
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <StatusDot tone={replicas.tone} label={replicas.detail} />
                    {utilization ? <StatusDot tone={utilization.tone} label={utilization.summary} /> : null}
                </div>
            }
            yaml={{ resourceType: 'horizontalpodautoscalers' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

const METRIC_NOUN = { one: 'metric', other: 'metrics' }
/** Metrics rendered at first. */
const INITIAL_METRICS = 10

function Metrics({ metrics }: { metrics: HPAMetric[] }) {
    if (metrics.length === 0) {
        return <p className="text-sm text-muted-foreground">This autoscaler names no metrics to scale on.</p>
    }
    return (
        <Capped items={metrics} limit={INITIAL_METRICS} noun={METRIC_NOUN}>
            {(visible) => (
                <ul className="divide-y rounded-md border bg-surface">
                    {visible.map((metric, index) => {
                        const reading = metricReading(metric)
                        return (
                            <li key={`${metric.type}-${metric.name}-${index}`} className="space-y-1.5 px-3 py-2.5">
                                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                                    <div className="min-w-0">
                                        <p className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{metric.name || metric.type}</p>
                                        <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{metricSource(metric)}</p>
                                    </div>
                                    <StatusDot tone={reading.tone} label={reading.label} className="tabular-nums" />
                                </div>
                                <SelectorTerms selector={metric.selector} />
                            </li>
                        )
                    })}
                </ul>
            )}
        </Capped>
    )
}

function Conditions({ conditions }: { conditions: HPACondition[] }) {
    if (conditions.length === 0) {
        return <p className="text-sm text-muted-foreground">None reported. The autoscaler has not been evaluated yet.</p>
    }
    return (
        <ul className="divide-y rounded-md border bg-surface">
            {conditions.map((condition) => (
                <li key={condition.type} className="px-3 py-2.5">
                    <div className="flex items-center justify-between gap-3">
                        <StatusDot tone={conditionTone(condition)} label={conditionLabel(condition)} className="min-w-0" />
                        {condition.reason ? (
                            <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={condition.reason}>{condition.reason}</span>
                        ) : null}
                    </div>
                    {condition.message ? (
                        <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{condition.message}</p>
                    ) : null}
                </li>
            ))}
        </ul>
    )
}

function ScalingRules({ rules, direction }: { rules: HPAScalingRules | undefined; direction: 'up' | 'down' }) {
    return (
        <ul className="space-y-0.5">
            {scalingRuleLines(rules, direction).map((line) => <li key={line}>{line}</li>)}
        </ul>
    )
}
