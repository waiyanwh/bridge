import { useState } from 'react'
import { Link2, Trash2 } from 'lucide-react'
import type { BridgeContextMapping } from '@/api'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { DataTable, type Column } from '@/components/ui/data-table'
import { InlineAlert } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { Tooltip } from '@/components/ui/tooltip'
import { useCluster } from '@/context/ClusterContext'
import { useBridgeContextMappings, useBridgeSessions, useDeleteContextMapping } from '@/hooks'
import { describeContext, formatDateTime, type Noun } from '@/lib/format'
import type { StatusTone } from '@/lib/status'
import { ContextTarget } from './ContextTarget'
import { mappingsOf, parseTime, sessionsOf } from './model'
import { useReportMappingChange } from './useReportMappingChange'

const MAPPING_NOUN: Noun = { one: 'mapping', other: 'mappings' }

const mappingKey = (mapping: BridgeContextMapping) => mapping.contextName

function clusterLabel(mapping: BridgeContextMapping) {
    return describeContext(mapping.contextName, mapping.clusterName)
}

function searchText(mapping: BridgeContextMapping): string {
    return [mapping.contextName, mapping.clusterName, clusterLabel(mapping).title, mapping.accountName ?? '', mapping.accountId, mapping.roleName, mapping.sessionName].join(' ')
}

function ClusterCell({ mapping }: { mapping: BridgeContextMapping }) {
    const label = clusterLabel(mapping)
    return (
        <div className="min-w-0">
            <div className="truncate font-medium" title={mapping.contextName}>{label.title}</div>
            {label.detail ? <div className="truncate text-xs text-muted-foreground">{label.detail}</div> : null}
        </div>
    )
}

function AccountCell({ mapping }: { mapping: BridgeContextMapping }) {
    return (
        <div className="min-w-0">
            {mapping.accountName ? <div className="truncate" title={mapping.accountName}>{mapping.accountName}</div> : null}
            <div className={mapping.accountName ? 'truncate font-mono text-xs tabular-nums text-muted-foreground' : 'truncate font-mono text-[0.8125rem] tabular-nums'}>
                {mapping.accountId}
            </div>
        </div>
    )
}

interface MappingStatus {
    tone: StatusTone
    label: string
    /** What the state means for connecting, shown on hover. */
    hint: string
}

/** Whether Bridge can use the mapping right now. Reads the session list and the kubeconfig contexts, which are already cached. */
function useMappingStatus(mapping: BridgeContextMapping): MappingStatus {
    const sessionsQuery = useBridgeSessions()
    const cluster = useCluster()
    if (sessionsQuery.data === undefined) {
        return sessionsQuery.isError
            ? { tone: 'neutral', label: 'Unknown', hint: "The sessions couldn't be loaded, so Bridge cannot tell whether this mapping works." }
            : { tone: 'neutral', label: 'Checking', hint: '' }
    }
    const session = sessionsOf(sessionsQuery.data).find((candidate) => candidate.name === mapping.sessionName)
    if (!session) {
        return { tone: 'danger', label: 'Session removed', hint: `The session ${mapping.sessionName} no longer exists. Bridge cannot connect to this cluster until it is added again or this mapping is removed.` }
    }
    if (!session.isLoggedIn) {
        return { tone: 'danger', label: 'Sign-in needed', hint: `The session ${mapping.sessionName} is not signed in. Bridge cannot connect to this cluster until you sign in.` }
    }
    const inKubeconfig = cluster.isLoading || cluster.error ? mapping.clusterName !== '' : cluster.contexts.some((context) => context.name === mapping.contextName)
    if (!inKubeconfig) {
        return { tone: 'warning', label: 'Not in kubeconfig', hint: 'Your kubeconfig has no context with this name, so the mapping is not used.' }
    }
    return { tone: 'success', label: 'Ready', hint: 'The session is signed in. Bridge uses this role when it connects to the cluster.' }
}

function StatusCell({ mapping }: { mapping: BridgeContextMapping }) {
    const status = useMappingStatus(mapping)
    return (
        <Tooltip content={status.hint}>
            <StatusDot tone={status.tone} label={status.label} />
        </Tooltip>
    )
}

function UpdatedCell({ mapping }: { mapping: BridgeContextMapping }) {
    const text = parseTime(mapping.updatedAt) === null ? '' : formatDateTime(mapping.updatedAt)
    return text ? <span className="tabular-nums">{text}</span> : <span className="text-muted-foreground">Unknown</span>
}

/** Removes one mapping, after saying what stops working. Each row owns its dialog, like the workload actions. */
function RemoveMapping({ mapping, withLabel = false }: { mapping: BridgeContextMapping; withLabel?: boolean }) {
    const [open, setOpen] = useState(false)
    const remove = useDeleteContextMapping()
    const report = useReportMappingChange()
    const cluster = useCluster()
    const title = clusterLabel(mapping).title

    const handleOpenChange = (next: boolean) => {
        if (!next) remove.reset()
        setOpen(next)
    }

    const confirm = () => {
        remove.mutate(mapping.contextName, {
            onSuccess: (result) => {
                report({ contextName: mapping.contextName, clusterTitle: title }, result)
                handleOpenChange(false)
            },
        })
    }

    return (
        <>
            {withLabel ? (
                <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-label={`Remove mapping of ${title}`}>Remove mapping</Button>
            ) : (
                <Tooltip content="Remove mapping" asChild>
                    <Button variant="ghost" size="icon-sm" className="text-muted-foreground" onClick={() => setOpen(true)} aria-label={`Remove mapping of ${title}`}>
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                </Tooltip>
            )}
            <ConfirmDialog
                open={open}
                onOpenChange={handleOpenChange}
                title={`Remove the role mapping of ${title}?`}
                tone="danger"
                confirmLabel="Remove mapping"
                onConfirm={confirm}
                isPending={remove.isPending}
                description={
                    <div className="grid gap-3">
                        <p>
                            Bridge stops creating EKS tokens for this cluster with <span className="font-mono text-foreground [overflow-wrap:anywhere]">{mapping.roleName}</span>.
                            It runs the credential command in your kubeconfig instead.
                        </p>
                        <p>
                            If Bridge edited that command when the role was mapped, the edit is not undone and the command may no longer work.
                            A backup of the kubeconfig from before the edit is next to the file.
                        </p>
                        {mapping.contextName === cluster.context ? (
                            <p>Bridge is connected to this cluster now and reconnects without the role right away. Open logs, shells and port forwards keep the credentials they started with.</p>
                        ) : null}
                    </div>
                }
            >
                <ContextTarget contextName={mapping.contextName} clusterName={mapping.clusterName} />
                {remove.isError ? <InlineAlert>{remove.error.message}</InlineAlert> : null}
            </ConfirmDialog>
        </>
    )
}

// A module constant: the table re-renders every row when the column list changes identity.
const mappingColumns: Column<BridgeContextMapping>[] = [
    {
        key: 'contextName',
        header: 'Cluster',
        primary: true,
        sortable: true,
        width: '24%',
        wrap: true,
        sortingFn: (a, b) => clusterLabel(a).title.localeCompare(clusterLabel(b).title),
        render: (mapping) => <ClusterCell mapping={mapping} />,
    },
    {
        key: 'accountId',
        header: 'AWS account',
        // Two unreadable columns otherwise; the role's hover text names the account.
        hideBelow: 'sm',
        sortable: true,
        wrap: true,
        sortingFn: (a, b) => (a.accountName || a.accountId).localeCompare(b.accountName || b.accountId),
        render: (mapping) => <AccountCell mapping={mapping} />,
    },
    {
        key: 'roleName',
        header: 'Role',
        sortable: true,
        className: 'font-mono text-[0.8125rem]',
        title: (mapping) => `${mapping.roleName} in ${mapping.accountName ? `${mapping.accountName} (${mapping.accountId})` : mapping.accountId}`,
    },
    {
        key: 'sessionName',
        header: 'Session',
        sortable: true,
        width: '9rem',
        hideBelow: 'md',
        title: (mapping) => mapping.sessionName,
    },
    {
        key: 'status',
        header: 'Status',
        // Fits "Not in kubeconfig".
        width: '11rem',
        render: (mapping) => <StatusCell mapping={mapping} />,
    },
    {
        key: 'updatedAt',
        header: 'Changed',
        sortable: true,
        width: '11rem',
        hideBelow: 'xl',
        render: (mapping) => <UpdatedCell mapping={mapping} />,
    },
    {
        key: 'actions',
        header: '',
        width: '3.5rem',
        align: 'right',
        render: (mapping) => <RemoveMapping mapping={mapping} />,
    },
]

/** The stacked form of a row on a narrow screen: the cluster, the role, the state, then the action. */
function MappingCard({ mapping }: { mapping: BridgeContextMapping }) {
    const status = useMappingStatus(mapping)
    return (
        <div className="grid gap-3">
            <ClusterCell mapping={mapping} />
            <dl className="grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-xs text-muted-foreground">AWS account</dt>
                <dd className="min-w-0 text-right"><AccountCell mapping={mapping} /></dd>
                <dt className="text-xs text-muted-foreground">Role</dt>
                <dd className="min-w-0 text-right font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{mapping.roleName}</dd>
                <dt className="text-xs text-muted-foreground">Session</dt>
                <dd className="min-w-0 text-right [overflow-wrap:anywhere]">{mapping.sessionName}</dd>
                <dt className="text-xs text-muted-foreground">Status</dt>
                <dd className="flex min-w-0 justify-end"><StatusDot tone={status.tone} label={status.label} /></dd>
            </dl>
            {/* The table explains the state on hover, which touch screens do not have. */}
            {status.hint && status.tone !== 'success' ? <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{status.hint}</p> : null}
            <div className="flex justify-end"><RemoveMapping mapping={mapping} withLabel /></div>
        </div>
    )
}

/** Which AWS role Bridge uses for which cluster. */
export function RoleMappingsPanel({ onShowSessions }: { onShowSessions: () => void }) {
    const query = useBridgeContextMappings()
    return (
        <DataTable
            data={query.data === undefined ? undefined : mappingsOf(query.data)}
            query={query}
            columns={mappingColumns}
            keyExtractor={mappingKey}
            itemName={MAPPING_NOUN}
            searchValue={searchText}
            searchPlaceholder="Search mappings…"
            mobileRender={(mapping) => <MappingCard mapping={mapping} />}
            empty={{
                icon: Link2,
                title: 'No role mappings',
                description: 'Bridge reaches every cluster with the credentials in your kubeconfig. To use an AWS SSO role for an EKS cluster, choose the role in a session and pick the cluster.',
                action: <Button variant="outline" size="sm" onClick={onShowSessions}>Go to sessions</Button>,
            }}
        />
    )
}
