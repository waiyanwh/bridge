import { useId, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import type { BridgeAccount, BridgeContextMapping, BridgeSession } from '@/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatCount } from '@/lib/format'
import { accountsOf, clusterNames, rolesOf } from './model'

/** Accounts rendered at first and added by each "Show more". An organisation can have hundreds. */
const PAGE = 20
/** Below this many accounts a filter is more clutter than help. */
const FILTER_FROM = 6

export interface RoleChoice {
    session: BridgeSession
    account: BridgeAccount
    roleName: string
}

interface AccountListProps {
    session: BridgeSession
    /** Mappings that take their role from this session. */
    mappings: BridgeContextMapping[]
    onChooseRole: (choice: RoleChoice) => void
}

interface Match {
    account: BridgeAccount
    /** Roles to list: all of them, or only the ones the filter matched. */
    roles: string[]
    /** True when the account is listed because of its roles, not its own name, id or email. */
    byRole: boolean
}

function matchAccounts(accounts: BridgeAccount[], query: string): Match[] {
    if (query === '') return accounts.map((account) => ({ account, roles: rolesOf(account), byRole: false }))
    const matches: Match[] = []
    for (const account of accounts) {
        const roles = rolesOf(account)
        const own = [account.accountName, account.accountId, account.email ?? ''].some((text) => text.toLowerCase().includes(query))
        if (own) {
            matches.push({ account, roles, byRole: false })
            continue
        }
        const matching = roles.filter((role) => role.toLowerCase().includes(query))
        if (matching.length > 0) matches.push({ account, roles: matching, byRole: true })
    }
    return matches
}

/**
 * The accounts of a session, one collapsed row each, with their roles inside. Long lists are
 * filtered by account name, id, email or role name, and rendered a page at a time.
 */
export function AccountList({ session, mappings, onChooseRole }: AccountListProps) {
    const listId = useId()
    const accounts = accountsOf(session)
    const [search, setSearch] = useState('')
    const [limit, setLimit] = useState(PAGE)
    // What the user opened or closed by hand. Everything else follows the default below.
    const [toggled, setToggled] = useState<Record<string, boolean>>({})

    const query = search.trim().toLowerCase()
    const matches = useMemo(() => matchAccounts(accounts, query), [accounts, query])
    const shown = matches.slice(0, limit)

    if (accounts.length === 0) {
        return (
            <p className="border-t px-4 py-3 text-sm text-muted-foreground">
                {session.lastSynced
                    ? 'AWS listed no accounts for this sign-in at the last sync.'
                    : session.isLoggedIn
                        ? 'The accounts of this session have not been loaded yet. Sync accounts to load them.'
                        : 'The accounts of this session have not been loaded yet. Sign in to load them.'}
            </p>
        )
    }

    return (
        <div className="border-t">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Accounts <span className="tabular-nums">({query === '' ? accounts.length : `${matches.length} of ${accounts.length}`})</span>
                </h3>
                {accounts.length >= FILTER_FROM ? (
                    <div className="relative w-full sm:w-64">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                        <Input
                            type="search"
                            value={search}
                            onChange={(event) => {
                                setSearch(event.target.value)
                                setLimit(PAGE)
                            }}
                            placeholder="Filter accounts and roles"
                            aria-label={`Filter the accounts and roles of ${session.name}`}
                            aria-controls={listId}
                            className="h-8 pl-8"
                        />
                    </div>
                ) : null}
            </div>

            {matches.length === 0 ? (
                <p role="status" className="border-t px-4 py-3 text-sm text-muted-foreground">
                    No account or role of this session matches <span className="font-medium text-foreground [overflow-wrap:anywhere]">{search.trim()}</span>.
                </p>
            ) : (
                <ul id={listId} className="divide-y border-t">
                    {shown.map(({ account, roles, byRole }) => {
                        const total = rolesOf(account).length
                        // Open by default when it is the only account, or when the filter matched one of its roles.
                        const open = toggled[account.accountId] ?? (accounts.length === 1 || byRole)
                        return (
                            <AccountRow
                                key={account.accountId}
                                account={account}
                                roles={roles}
                                totalRoles={total}
                                open={open && total > 0}
                                onToggle={() => setToggled((current) => ({ ...current, [account.accountId]: !open }))}
                                mappings={mappings}
                                onChooseRole={(roleName) => onChooseRole({ session, account, roleName })}
                            />
                        )
                    })}
                </ul>
            )}

            {matches.length > limit ? (
                <div className="flex items-center justify-between gap-3 border-t px-4 py-2.5">
                    <p className="text-xs tabular-nums text-muted-foreground">Showing {limit} of {formatCount(matches.length, { one: 'account', other: 'accounts' })}</p>
                    <Button variant="outline" size="sm" onClick={() => setLimit((current) => current + PAGE)}>
                        Show {Math.min(PAGE, matches.length - limit)} more
                    </Button>
                </div>
            ) : null}
        </div>
    )
}

interface AccountRowProps {
    account: BridgeAccount
    roles: string[]
    totalRoles: number
    open: boolean
    onToggle: () => void
    mappings: BridgeContextMapping[]
    onChooseRole: (roleName: string) => void
}

function AccountRow({ account, roles, totalRoles, open, onToggle, mappings, onChooseRole }: AccountRowProps) {
    const panelId = useId()
    const name = account.accountName || account.accountId
    const used = mappings.filter((mapping) => mapping.accountId === account.accountId)
    const summary = (
        <>
            <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium" title={name}>{name}</span>
                <span className="block truncate text-xs text-muted-foreground" title={account.email || undefined}>
                    <span className="font-mono tabular-nums">{account.accountId}</span>
                    {account.email ? ` · ${account.email}` : null}
                </span>
            </span>
            <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                {totalRoles === 0 ? 'No roles' : roles.length === totalRoles
                    ? formatCount(totalRoles, { one: 'role', other: 'roles' })
                    : `${roles.length} of ${formatCount(totalRoles, { one: 'role', other: 'roles' })}`}
                {used.length > 0 ? <span className="block text-foreground">{used.length} in use</span> : null}
            </span>
        </>
    )

    if (totalRoles === 0) {
        // Nothing to open: a plain row, not a button that does nothing.
        return (
            <li className="flex min-h-12 items-center gap-3 px-4 py-2">
                <span className="h-4 w-4 shrink-0" aria-hidden="true" />
                {summary}
            </li>
        )
    }

    const Chevron = open ? ChevronDown : ChevronRight
    return (
        <li>
            <button
                type="button"
                onClick={onToggle}
                aria-expanded={open}
                aria-controls={panelId}
                className="flex min-h-12 w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                <Chevron className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                {summary}
            </button>
            {open ? (
                <ul id={panelId} aria-label={`Roles in ${name}`} className="divide-y border-t bg-surface">
                    {roles.map((roleName) => {
                        const clusters = used.filter((mapping) => mapping.roleName === roleName)
                        return (
                            <li key={roleName} className="flex min-h-11 items-center gap-3 py-1.5 pl-4 pr-4 sm:pl-11">
                                <div className="min-w-0 flex-1">
                                    {/* Whole on a narrow screen: there is no hover there to read a name that is cut off. */}
                                    <p className="font-mono text-[0.8125rem] [overflow-wrap:anywhere] sm:truncate" title={roleName}>{roleName}</p>
                                    {clusters.length > 0 ? (
                                        <p
                                            className="truncate text-xs text-muted-foreground"
                                            title={clusters.map((mapping) => mapping.contextName).join('\n')}
                                        >
                                            Used for {clusterNames(clusters)}
                                        </p>
                                    ) : null}
                                </div>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="shrink-0"
                                    onClick={() => onChooseRole(roleName)}
                                    aria-label={`Use for a cluster: ${roleName} in ${name}`}
                                >
                                    <span className="sm:hidden">Use</span>
                                    <span className="hidden sm:inline">Use for a cluster</span>
                                </Button>
                            </li>
                        )
                    })}
                </ul>
            ) : null}
        </li>
    )
}
