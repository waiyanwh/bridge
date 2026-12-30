import { useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface PageHeaderProps {
    title: string
    description?: ReactNode
    /** Sits beside the title, e.g. a count badge. */
    meta?: ReactNode
    actions?: ReactNode
    className?: string
}

export function PageHeader({ title, description, meta, actions, className }: PageHeaderProps) {
    return (
        <header className={cn('mb-5 grid grid-cols-[minmax(9rem,1fr)_auto] items-start gap-x-3', className)}>
            <div className="flex min-w-0 flex-wrap items-center gap-2 self-center sm:self-start">
                <h1 className="page-title [overflow-wrap:anywhere]">{title}</h1>
                {meta}
            </div>
            {/* Beside the title at every width. On a phone the description gets the full width under both. */}
            {description ? <p className="page-description col-span-2 row-start-2 [overflow-wrap:anywhere] sm:col-span-1">{description}</p> : null}
            {actions ? <div className="col-start-2 row-start-1 flex flex-wrap items-center justify-end gap-2 sm:row-span-2">{actions}</div> : null}
        </header>
    )
}

interface RefreshButtonProps {
    /** Starts the refresh. Return the promise (e.g. `query.refetch()`) so the button knows when it is done. */
    onRefresh: () => unknown
    className?: string
}

// Long enough to be seen. A refresh that answers in 20ms would otherwise look like nothing happened.
const MIN_BUSY_MS = 400

/**
 * The refresh control every list page uses. It shows activity only for a refresh the user asked
 * for: lists also refresh on a timer, and a control that spins every few seconds is noise.
 */
export function RefreshButton({ onRefresh, className }: RefreshButtonProps) {
    const [busy, setBusy] = useState(false)
    const mounted = useRef(true)

    useEffect(() => {
        mounted.current = true
        return () => {
            mounted.current = false
        }
    }, [])

    const handleClick = () => {
        const started = Date.now()
        setBusy(true)
        const finish = () => {
            const remaining = Math.max(0, MIN_BUSY_MS - (Date.now() - started))
            window.setTimeout(() => {
                if (mounted.current) setBusy(false)
            }, remaining)
        }
        // A failed refresh is reported by the list itself; the button only needs to stop spinning.
        Promise.resolve(onRefresh()).then(finish, finish)
    }

    return (
        <Button
            variant="outline"
            size="sm"
            onClick={handleClick}
            disabled={busy}
            aria-busy={busy || undefined}
            className={className}
        >
            <RotateCw className={cn('h-3.5 w-3.5', busy && 'animate-spin')} aria-hidden="true" />
            Refresh
        </Button>
    )
}
