import { ProtectionMark } from '@/components/protection/ProtectionMark'
import { CopyButton } from '@/components/ui/copy-button'
import { Tooltip } from '@/components/ui/tooltip'
import { useActiveContextInfo, useCluster } from '@/context/ClusterContext'
import { describeContext } from '@/lib/format'
import { DashboardCard } from './DashboardCard'

/** Which cluster this is: a readable name, then the full identifiers to copy into a terminal. */
export function ClusterFacts() {
    const { context, cluster, server } = useCluster()
    const active = useActiveContextInfo()
    const label = describeContext(context ?? '', cluster)
    const facts = [
        { label: 'Context', copyName: 'context name', value: context ?? '' },
        // `aws eks update-kubeconfig` names the context after the cluster; the same ARN twice says nothing.
        { label: 'Cluster', copyName: 'cluster name', value: cluster === context ? '' : cluster },
        { label: 'API server', copyName: 'API server address', value: server },
    ].filter((fact) => fact.value !== '')

    return (
        <DashboardCard title="Cluster">
            <div className="px-4 py-3">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{label.title || 'Unknown cluster'}</p>
                {label.detail ? <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{label.detail}</p> : null}
                <ProtectionMark info={active} className="mt-1 text-xs" />
            </div>
            {facts.length > 0 ? (
                <dl className="divide-y border-t">
                    {facts.map((fact) => (
                        <div key={fact.label} className="flex items-start gap-2 py-2 pl-4 pr-2">
                            <div className="min-w-0 flex-1">
                                <dt className="text-xs text-muted-foreground">{fact.label}</dt>
                                <dd className="mt-0.5 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{fact.value}</dd>
                            </div>
                            <Tooltip content={`Copy ${fact.copyName}`} asChild>
                                <CopyButton value={fact.value} label={`Copy ${fact.copyName}`} className="shrink-0" />
                            </Tooltip>
                        </div>
                    ))}
                </dl>
            ) : null}
        </DashboardCard>
    )
}
