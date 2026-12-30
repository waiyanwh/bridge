import { toast } from '@/components/ui/toast'
import type { DeviceAuthorizationBackgroundResult } from '@/hooks'
import { formatCount } from '@/lib/format'

/**
 * Tells the user how an account sync ended when its dialog was closed before it finished.
 * Names and counts only: nothing from the sign-in itself is ever put in a toast.
 */
export function reportBackgroundSync({ target, accountsCount, failedAccounts = [], error }: DeviceAuthorizationBackgroundResult): void {
    if (error !== undefined) {
        toast.error(`Couldn't load the accounts of ${target.sessionName}`, { description: error })
        return
    }
    const kept = failedAccounts.some((account) => account.previousRolesKept)
    const loaded = `Bridge has ${formatCount(accountsCount ?? 0, { one: 'account', other: 'accounts' })}`
    toast.success(`Signed in to ${target.sessionName}`, {
        description: failedAccounts.length > 0
            ? `${loaded}. The roles of ${formatCount(failedAccounts.length, { one: 'account', other: 'accounts' })} could not be read${kept ? ', so Bridge kept the previous ones where it had them' : ''}; sync the session to try again.`
            : `${loaded}.`,
    })
}
