import { describeContext } from '@/lib/format'

/**
 * Names the kubeconfig context a mapping change is about, in full. Two accounts can each have a
 * cluster called "production", so the short name alone does not say which one is meant.
 * (`ClusterTarget` is not used here: it names the cluster Bridge is connected to, which is often another one.)
 */
export function ContextTarget({ contextName, clusterName }: { contextName: string; clusterName?: string }) {
    const label = describeContext(contextName, clusterName)
    return (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <dt className="text-muted-foreground">Cluster</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">{label.title}</span>
                {label.detail ? <span className="block text-muted-foreground">{label.detail}</span> : null}
            </dd>
            {label.title !== contextName ? (
                <>
                    <dt className="text-muted-foreground">Context</dt>
                    <dd className="min-w-0 font-mono [overflow-wrap:anywhere]">{contextName}</dd>
                </>
            ) : null}
        </dl>
    )
}
