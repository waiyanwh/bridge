import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { useActiveContextInfo } from '@/context/ClusterContext'
import { useProtectionGate } from '@/context/ProtectionContext'
import { useLockContext } from '@/hooks'
import { cn } from '@/lib/utils'
import { ProtectionMark } from './ProtectionMark'

/** The state of the connected cluster when it is protected, with the way to unlock it or lock it again. */
export function ProtectionControl({ className }: { className?: string }) {
    const active = useActiveContextInfo()
    const { locked, requestUnlock } = useProtectionGate()
    const lock = useLockContext()
    if (!active?.protected) return null

    const lockNow = () => {
        lock.mutate(active.name, {
            onError: (error) => toast.error("Couldn't lock the cluster", { description: error.message }),
        })
    }

    return (
        <div className={cn('flex shrink-0 items-center gap-1 text-xs', className)}>
            {/* Both parts have the width of their longest text, so nothing around them moves. */}
            <ProtectionMark info={active} className="min-w-[8rem] justify-end" />
            {/* One button for both, so it keeps the focus when the state changes. */}
            <Button
                variant="ghost"
                size="sm"
                className="h-7 w-[4.75rem] px-0 text-xs"
                onClick={locked ? requestUnlock : lockNow}
                loading={lock.isPending}
            >
                {locked ? 'Unlock…' : 'Lock now'}
            </Button>
            {/* Announces the change of state, but not every minute of the countdown. */}
            <span role="status" className="sr-only">{locked ? 'The cluster is protected.' : 'The cluster is unlocked.'}</span>
        </div>
    )
}
