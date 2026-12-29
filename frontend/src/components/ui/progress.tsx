import { cn } from '@/lib/utils'

interface ProgressProps {
    value: number
    max?: number
    className?: string
    indicatorClassName?: string
    /** Accessible name, e.g. "CPU usage". */
    label?: string
}

export function Progress({ value, max = 100, className, indicatorClassName, label }: ProgressProps) {
    const safeMax = max > 0 ? max : 100
    const percentage = Math.min(Math.max((value / safeMax) * 100, 0), 100)

    const tone = percentage >= 90 ? 'bg-status-danger' : percentage >= 80 ? 'bg-status-warning' : 'bg-primary'

    return (
        <div
            className={cn('relative h-2 w-full overflow-hidden rounded-full bg-muted', className)}
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={safeMax}
            aria-valuenow={Math.min(Math.max(value, 0), safeMax)}
        >
            {/* Moved with a transform rather than resized, so updates never trigger layout. */}
            <div
                className={cn('h-full w-full rounded-full transition-transform duration-300', tone, indicatorClassName)}
                style={{ transform: `translateX(-${100 - percentage}%)` }}
            />
        </div>
    )
}
