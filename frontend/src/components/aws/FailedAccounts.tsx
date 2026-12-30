import type { FailedAccount } from '@/api'
import { InlineAlert } from '@/components/ui/state'
import { formatCount } from '@/lib/format'

/** Enough to recognise a pattern; when everything fails, the reasons repeat. */
const MAX_LISTED = 5

function outcome(count: number, kept: number): string {
    if (kept === count) return `${count === 1 ? 'Its' : 'Their'} roles are kept from the last successful sync.`
    if (kept === 0) return `${count === 1 ? 'It is' : 'They are'} missing from the list.`
    return `The roles of ${kept} are kept from the last successful sync; the others are missing from the list.`
}

/** Says which accounts a sync could not read, why, and what became of them. Nothing when it read them all. */
export function FailedAccounts({ accounts }: { accounts: FailedAccount[] }) {
    if (accounts.length === 0) return null
    const listed = accounts.slice(0, MAX_LISTED)
    const rest = accounts.length - listed.length
    const kept = accounts.filter((account) => account.previousRolesKept).length
    const mixed = kept > 0 && kept < accounts.length
    return (
        <InlineAlert tone="warning">
            <p>
                Bridge could not read the roles of {formatCount(accounts.length, { one: 'account', other: 'accounts' })}.{' '}
                {outcome(accounts.length, kept)} Sync the session to try again.
            </p>
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {listed.map((account) => (
                    <li key={account.accountId}>
                        <span className="font-medium text-foreground">{account.accountName || account.accountId}</span>
                        {account.accountName ? <span className="tabular-nums"> ({account.accountId})</span> : null}: {account.reason}
                        {mixed ? (account.previousRolesKept ? ' Previous roles kept.' : ' Missing from the list.') : null}
                    </li>
                ))}
                {rest > 0 ? <li>and {formatCount(rest, { one: 'more account', other: 'more accounts' })}</li> : null}
            </ul>
        </InlineAlert>
    )
}
