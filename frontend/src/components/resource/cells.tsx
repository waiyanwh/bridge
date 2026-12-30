import { Badge } from '@/components/ui/badge'
import { StatusDot } from '@/components/ui/status-dot'
import { replicaTone } from '@/lib/status'
import { formatNumber, shortImageName } from '@/lib/format'
import { cn } from '@/lib/utils'

/** Placeholder for a value that does not exist, read aloud as "none" instead of "dash". */
export function Dash() {
    return (
        <span className="text-muted-foreground" aria-label="None">
            —
        </span>
    )
}

/** Shows `value`, or a dash when it is empty. */
export function TextOrDash({ value, className }: { value: string | number | null | undefined; className?: string }) {
    if (value === null || value === undefined || value === '') return <Dash />
    return <span className={className}>{value}</span>
}

/**
 * Container images in one line: the first image's short name and a count of the rest. The full
 * references are in the tooltip; a cell must not grow with the number of containers.
 */
export function ImagesCell({ images }: { images: string[] | undefined }) {
    if (!images || images.length === 0) return <Dash />
    return (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle" title={images.join('\n')}>
            <span className="truncate font-mono text-[0.8125rem] text-muted-foreground">{shortImageName(images[0])}</span>
            {images.length > 1 ? (
                <Badge variant="secondary" className="shrink-0 px-1.5 text-[0.6875rem]">
                    +{images.length - 1}
                </Badge>
            ) : null}
        </span>
    )
}

interface ReplicasCellProps {
    ready: number
    desired: number
    /** Text to show; defaults to `ready/desired`. */
    label?: string
}

/** Ready versus desired replicas, coloured by how far apart they are. */
export function ReplicasCell({ ready, desired, label }: ReplicasCellProps) {
    return <StatusDot tone={replicaTone(ready, desired)} label={label ?? `${ready}/${desired}`} />
}

/** A count that draws attention only when it is not zero, such as restarts. */
export function CountCell({ value, warnAbove = 0 }: { value: number; warnAbove?: number }) {
    return (
        <span className={cn('tabular-nums', value > warnAbove ? 'font-medium text-status-warning' : 'text-muted-foreground')}>
            {formatNumber(value)}
        </span>
    )
}
