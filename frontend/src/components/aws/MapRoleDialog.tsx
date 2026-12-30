import { useId, useMemo, useState, type FormEvent } from 'react'
import { Search } from 'lucide-react'
import { KUBECONFIG_UPDATE_FAILED, connectionOfStoredMapping, isApiError, type BridgeContextMapping, type ContextInfo } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, InlineAlert } from '@/components/ui/state'
import { useCluster } from '@/context/ClusterContext'
import { useBridgeContextMappings, useMapContextToRole } from '@/hooks'
import { describeContext } from '@/lib/format'
import type { RoleChoice } from './AccountList'
import { ContextTarget } from './ContextTarget'
import { eksClusterOf, mappingsOf, type EksCluster } from './model'
import { useReportMappingChange } from './useReportMappingChange'

interface MapRoleDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The role to map. Kept by the owner after closing, so the content does not empty while the dialog fades out. */
    choice: RoleChoice | null
}

/** Chooses the cluster (kubeconfig context) that Bridge should reach with an AWS role. */
export function MapRoleDialog({ open, onOpenChange, choice }: MapRoleDialogProps) {
    const mapRole = useMapContextToRole()

    const handleOpenChange = (next: boolean) => {
        // Stay open while the request runs: it edits the kubeconfig, so its outcome must be seen.
        if (!next && mapRole.isPending) return
        if (!next) mapRole.reset()
        onOpenChange(next)
    }

    return (
        <Dialog open={open && choice !== null} onOpenChange={handleOpenChange}>
            <DialogContent className="max-w-lg">
                {/* Mounted with the dialog, so the form is fresh every time it opens. */}
                {choice ? <MapRoleForm choice={choice} mapRole={mapRole} onSaved={() => onOpenChange(false)} onDone={() => handleOpenChange(false)} /> : null}
            </DialogContent>
        </Dialog>
    )
}

interface Option {
    context: ContextInfo
    title: string
    detail: string
    eks: EksCluster | null
    mapping: BridgeContextMapping | undefined
}

interface Group {
    label: string
    options: Option[]
}

/** Clusters in the role's own account first: that is where a role normally has access. */
function groupOptions(options: Option[], accountId: string): Group[] {
    const groups: Group[] = [
        { label: `EKS clusters in account ${accountId}`, options: options.filter((option) => option.eks?.accountId === accountId) },
        { label: 'EKS clusters in other accounts', options: options.filter((option) => option.eks !== null && option.eks.accountId !== accountId) },
        { label: 'Other contexts', options: options.filter((option) => option.eks === null) },
    ]
    return groups.filter((group) => group.options.length > 0)
}

function MapRoleForm({ choice, mapRole, onSaved, onDone }: {
    choice: RoleChoice
    mapRole: ReturnType<typeof useMapContextToRole>
    /** Closes after the mapping was stored. */
    onSaved: () => void
    onDone: () => void
}) {
    const { session, account, roleName } = choice
    const groupName = useId()
    const cluster = useCluster()
    const mappingsQuery = useBridgeContextMappings()
    const report = useReportMappingChange()
    const [search, setSearch] = useState('')
    const [selected, setSelected] = useState<string | null>(null)

    const options = useMemo<Option[]>(() => {
        const mappings = mappingsOf(mappingsQuery.data)
        return cluster.contexts.map((context) => ({
            context,
            ...describeContext(context.name, context.cluster),
            eks: eksClusterOf(context.name, context.cluster),
            mapping: mappings.find((mapping) => mapping.contextName === context.name),
        }))
    }, [cluster.contexts, mappingsQuery.data])

    const query = search.trim().toLowerCase()
    const groups = useMemo(
        () => groupOptions(
            query === '' ? options : options.filter((option) => `${option.context.name} ${option.context.cluster} ${option.title}`.toLowerCase().includes(query)),
            account.accountId,
        ),
        [options, query, account.accountId],
    )

    const option = options.find((candidate) => candidate.context.name === selected)
    const alreadyMapped = option?.mapping !== undefined
        && option.mapping.sessionName === session.name
        && option.mapping.accountId === account.accountId
        && option.mapping.roleName === roleName
    // The backend stores the mapping before it edits the kubeconfig, so this failure is a partial success.
    const savedWithoutKubeconfig = mapRole.isError && isApiError(mapRole.error) && mapRole.error.code === KUBECONFIG_UPDATE_FAILED
    const accountName = account.accountName || account.accountId

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        if (!option || alreadyMapped) return
        const change = { contextName: option.context.name, clusterTitle: option.title, roleName }
        mapRole.mutate(
            { contextName: option.context.name, sessionName: session.name, accountId: account.accountId, roleName },
            {
                onSuccess: (result) => {
                    report(change, result)
                    // `onDone` still sees this request as pending, so close through a settled mutation.
                    mapRole.reset()
                    onSaved()
                },
                onError: (error) => {
                    // The dialog stays open and says what happened to the kubeconfig; this is about the connection.
                    const connection = connectionOfStoredMapping(error)
                    if (connection?.connection === 'failed') report(change, connection)
                },
            },
        )
    }

    let list
    if (cluster.isLoading) {
        list = (
            <div className="grid gap-2 rounded-md border p-3" aria-busy="true" aria-label="Loading clusters">
                {[0, 1, 2].map((row) => <Skeleton key={row} className="h-9 w-full" />)}
            </div>
        )
    } else if (cluster.error && cluster.contexts.length === 0) {
        list = <ErrorState size="sm" title="Couldn't load the clusters" message={cluster.error.message} onRetry={cluster.refetch} />
    } else if (cluster.contexts.length === 0) {
        list = <EmptyState size="sm" title="No clusters in your kubeconfig" description="Add the cluster to your kubeconfig first, for example with aws eks update-kubeconfig." />
    } else {
        list = (
            <>
                {cluster.contexts.length > 6 ? (
                    <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input
                            type="search"
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            // Enter in the filter must not submit the form and edit the kubeconfig.
                            onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }}
                            placeholder="Filter clusters"
                            aria-label="Filter clusters"
                            className="pl-8"
                        />
                    </div>
                ) : null}
                <div className="max-h-64 overflow-y-auto overscroll-contain rounded-md border">
                    {groups.length === 0 ? (
                        <p className="px-3 py-3 text-sm text-muted-foreground">No cluster matches the filter.</p>
                    ) : groups.map((group) => (
                        <fieldset key={group.label} disabled={mapRole.isPending} className="min-w-0 border-b last:border-b-0">
                            <legend className="float-left w-full bg-muted/50 px-3 py-1.5 text-xs font-medium text-muted-foreground">{group.label}</legend>
                            <div className="clear-both divide-y">
                                {group.options.map((candidate) => (
                                    <label
                                        key={candidate.context.name}
                                        title={candidate.context.name}
                                        className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-muted/50 has-[:checked]:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring"
                                    >
                                        <input
                                            type="radio"
                                            name={groupName}
                                            value={candidate.context.name}
                                            checked={selected === candidate.context.name}
                                            onChange={() => {
                                                setSelected(candidate.context.name)
                                                mapRole.reset()
                                            }}
                                            className="h-4 w-4 shrink-0 accent-primary focus-visible:outline-none"
                                        />
                                        {/* Under the name on a narrow screen, where side by side would cut both off. */}
                                        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
                                            <span className="min-w-0 sm:flex-1">
                                                <span className="block text-sm font-medium [overflow-wrap:anywhere] sm:truncate">{candidate.title}</span>
                                                {candidate.detail ? <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere] sm:truncate">{candidate.detail}</span> : null}
                                            </span>
                                            {candidate.mapping ? (
                                                <span className="truncate text-xs text-muted-foreground sm:max-w-[40%] sm:shrink-0" title={`Uses ${candidate.mapping.roleName} from session ${candidate.mapping.sessionName}`}>
                                                    Uses {candidate.mapping.roleName}
                                                </span>
                                            ) : null}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        </fieldset>
                    ))}
                </div>
            </>
        )
    }

    return (
        // One column that may shrink: a long context name is cut off instead of widening the dialog.
        <form onSubmit={handleSubmit} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" noValidate>
            <DialogHeader>
                <DialogTitle>Use this role for a cluster</DialogTitle>
                <DialogDescription>
                    Bridge will reach the cluster you choose as <span className="font-mono text-foreground">{roleName}</span> in{' '}
                    <span className="font-medium text-foreground">{accountName}</span>, signed in through the session{' '}
                    <span className="font-medium text-foreground">{session.name}</span>.
                </DialogDescription>
            </DialogHeader>

            {list}

            {option && !savedWithoutKubeconfig ? (
                <Consequences option={option} choice={choice} alreadyMapped={alreadyMapped} isConnected={option.context.name === cluster.context} />
            ) : null}
            {mappingsQuery.data === undefined && mappingsQuery.isError ? (
                <InlineAlert tone="warning">
                    Bridge couldn't load the current mappings. If this cluster has one already, it is replaced. {mappingsQuery.error.message}
                </InlineAlert>
            ) : null}

            {savedWithoutKubeconfig ? (
                <InlineAlert tone="warning">
                    The mapping was saved and Bridge will use the role, but your kubeconfig was not changed: {mapRole.error?.message}
                </InlineAlert>
            ) : mapRole.isError ? (
                <InlineAlert>{mapRole.error.message}</InlineAlert>
            ) : null}

            <DialogFooter>
                {savedWithoutKubeconfig ? (
                    <Button type="button" onClick={onDone}>Done</Button>
                ) : (
                    <>
                        <Button type="button" variant="outline" onClick={onDone} disabled={mapRole.isPending}>Cancel</Button>
                        <Button type="submit" disabled={!option || alreadyMapped} loading={mapRole.isPending}>Map role</Button>
                    </>
                )}
            </DialogFooter>
        </form>
    )
}

/** What mapping this role to the chosen cluster does, and what could go wrong with it. Stated before the change is made. */
function Consequences({ option, choice, alreadyMapped, isConnected }: { option: Option; choice: RoleChoice; alreadyMapped: boolean; isConnected: boolean }) {
    const { session, account } = choice
    if (alreadyMapped) {
        return <InlineAlert tone="info">This cluster already uses this role.</InlineAlert>
    }
    return (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <ContextTarget contextName={option.context.name} clusterName={option.context.cluster} />
            {option.mapping ? (
                <InlineAlert tone="warning">
                    This replaces the current mapping of the cluster: <span className="font-mono">{option.mapping.roleName}</span> in{' '}
                    {option.mapping.accountName || option.mapping.accountId}, from the session {option.mapping.sessionName}.
                </InlineAlert>
            ) : null}
            {option.eks === null ? (
                <InlineAlert tone="warning">
                    This context does not contain an EKS cluster ARN. Bridge can only create tokens for EKS and reads the cluster's name from that ARN, so connecting with this role will probably fail.
                </InlineAlert>
            ) : option.eks.accountId !== account.accountId ? (
                <InlineAlert tone="warning">
                    The cluster is in account <span className="font-mono">{option.eks.accountId}</span> and the role in <span className="font-mono">{account.accountId}</span>.
                    Bridge can connect only if the cluster grants access to this role from the other account.
                </InlineAlert>
            ) : null}
            {!session.isLoggedIn ? (
                <InlineAlert tone="warning">
                    The session {session.name} is not signed in. Bridge cannot connect to the cluster with this role until you sign in.
                    {isConnected ? ' Until then it keeps its current connection to the cluster.' : ''}
                </InlineAlert>
            ) : isConnected ? (
                <InlineAlert tone="info">
                    Bridge is connected to this cluster now and reconnects with the role right away. Open logs, shells and port forwards keep the credentials they started with.
                </InlineAlert>
            ) : null}
            <p className="text-xs leading-5 text-muted-foreground">
                With the mapping, Bridge creates the EKS token for this cluster itself with this role instead of running the credential command in your kubeconfig.
                Bridge also edits that command in the kubeconfig: its AWS profile setting is replaced with Bridge's AWS configuration, after a backup of the file is saved.
                kubectl and other tools that use this context are affected by that edit.
            </p>
        </div>
    )
}
