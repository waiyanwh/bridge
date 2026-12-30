import { ProtectionMark } from '@/components/protection/ProtectionMark'
import { useActiveContextInfo, useCluster } from '@/context/ClusterContext'
import { describeContext } from '@/lib/format'

/**
 * States where a change is about to land. Shown in every confirmation that modifies the cluster:
 * with several clusters a click away, "which one?" is the mistake worth preventing.
 */
export function ClusterTarget({ namespace }: { namespace?: string }) {
    const { context, cluster } = useCluster()
    const active = useActiveContextInfo()
    const label = describeContext(context ?? '', cluster)
    return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <dt className="text-muted-foreground">Cluster</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]" title={context ?? undefined}>
                <span className="block font-mono">{label.title}</span>
                {label.detail ? <span className="block text-muted-foreground">{label.detail}</span> : null}
                <ProtectionMark info={active} />
            </dd>
            {namespace ? (
                <>
                    <dt className="text-muted-foreground">Namespace</dt>
                    <dd className="min-w-0 font-mono [overflow-wrap:anywhere]">{namespace}</dd>
                </>
            ) : null}
        </dl>
    )
}
