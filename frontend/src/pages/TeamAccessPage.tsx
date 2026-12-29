import { useRef, useState, type MouseEvent } from 'react'
import { Plus, Users } from 'lucide-react'
import type { BridgeAccessUser } from '@/api'
import {
    GRANT_NOUN,
    GrantAccessDialog,
    GrantDetailSheet,
    grantColumns,
    grantDefaultSort,
    grantKey,
    grantRowLabel,
    grantSearchText,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useAccessUsers, useUrlDetailSelection } from '@/hooks'

const NO_GRANTS: BridgeAccessUser[] = []

export function TeamAccessPage() {
    const query = useAccessUsers()
    const grants = query.data?.users
    const selection = useUrlDetailSelection(grants, grantKey)
    const [granting, setGranting] = useState(false)
    // Granting waits for the list: without it a taken name cannot be refused, and a grant
    // that cannot be listed afterwards cannot be revoked from here either.
    const listLoaded = grants !== undefined

    const headerButton = useRef<HTMLButtonElement>(null)
    const opener = useRef<HTMLButtonElement | null>(null)
    const startGranting = (event: MouseEvent<HTMLButtonElement>) => {
        opener.current = event.currentTarget
        setGranting(true)
    }
    // The button in the empty state is gone once the first grant exists; the one in the header stays.
    const returnFocus = () => (opener.current?.isConnected ? opener.current : headerButton.current)?.focus()

    return (
        <>
            <PageHeader
                title="Team Access"
                description="Kubeconfigs for teammates and automation, each limited to one namespace of this cluster and, unless you choose otherwise, to a period of time."
                actions={
                    <>
                        <RefreshButton onRefresh={() => query.refetch()} />
                        {/* The title is on a wrapper: a disabled button receives no pointer events. */}
                        <span className="inline-flex" title={listLoaded ? undefined : 'Available once the existing grants have loaded'}>
                            <Button ref={headerButton} size="sm" onClick={startGranting} disabled={!listLoaded}>
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                Grant access
                            </Button>
                        </span>
                    </>
                }
            />

            <DataTable
                data={grants}
                query={query}
                columns={grantColumns}
                keyExtractor={grantKey}
                itemName={GRANT_NOUN}
                searchValue={grantSearchText}
                searchPlaceholder="Search access grants…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={grantRowLabel}
                defaultSort={grantDefaultSort}
                empty={{
                    icon: Users,
                    title: 'No access granted in this cluster',
                    description: 'Grant access to one namespace, then hand over the kubeconfig Bridge generates for it.',
                    action: (
                        <Button size="sm" onClick={startGranting}>
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            Grant access
                        </Button>
                    ),
                }}
            />

            <GrantDetailSheet
                grant={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
                onRefresh={() => { void query.refetch() }}
            />

            <GrantAccessDialog open={granting} onOpenChange={setGranting} returnFocus={returnFocus} grants={grants ?? NO_GRANTS} />
        </>
    )
}
