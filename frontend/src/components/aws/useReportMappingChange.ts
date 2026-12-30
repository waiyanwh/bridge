import { useCallback } from 'react'
import { errorMessage, type ConnectionResult } from '@/api'
import { toast } from '@/components/ui/toast'
import { useReloadContext } from '@/hooks'
import { describeMappingChange, type MappingChange } from './mappingChange'

/**
 * Tells the user whether a changed mapping is in use. When Bridge could not reconnect, the toast stays
 * until it is dismissed and offers to try again, which also works after the dialog that caused it is gone.
 */
export function useReportMappingChange(): (change: MappingChange, result: ConnectionResult) => void {
    const { mutateAsync: reload } = useReloadContext()

    return useCallback((change, result) => {
        const report = (outcome: ConnectionResult, id?: string | number) => {
            const { tone, title, description } = describeMappingChange(change, outcome)
            if (tone === 'success') {
                toast.success(title, { id, description })
                return
            }
            toast.warning(title, {
                id,
                description,
                duration: Infinity,
                closeButton: true,
                action: { label: 'Retry', onClick: () => { void retry() } },
            })
        }
        const retry = async () => {
            const id = toast.loading(`Reconnecting to ${change.clusterTitle}…`)
            const outcome = await reload(change.contextName).catch((error: unknown): ConnectionResult => ({
                connection: 'failed',
                reconnectError: errorMessage(error),
            }))
            report(outcome, id)
        }
        report(result)
    }, [reload])
}
