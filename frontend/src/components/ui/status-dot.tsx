import type { StatusTone } from '@/lib/status'
import { cn } from '@/lib/utils'

interface StatusDotProps {
    /** Status colour; neutral when omitted. */
    tone?: StatusTone
    label: string
    className?: string
    /** Render as a tinted pill instead of a plain dot and label. */
    withBackground?: boolean
}

const dotColors: Record<StatusTone, string> = {
    success: 'bg-status-success',
    warning: 'bg-status-warning',
    danger: 'bg-status-danger',
    info: 'bg-status-info',
    neutral: 'bg-status-neutral',
}

const textColors: Record<StatusTone, string> = {
    success: 'text-status-success',
    warning: 'text-status-warning',
    danger: 'text-status-danger',
    info: 'text-status-info',
    neutral: 'text-muted-foreground',
}

const pillColors: Record<StatusTone, string> = {
    success: 'bg-status-success/10',
    warning: 'bg-status-warning/10',
    danger: 'bg-status-danger/10',
    info: 'bg-status-info/10',
    neutral: 'bg-muted',
}

export function StatusDot({ tone, label, className, withBackground = false }: StatusDotProps) {
    const resolved = tone ?? 'neutral'
    return (
        <span
            className={cn(
                'inline-flex max-w-full items-center gap-2',
                withBackground && cn('rounded-full px-2.5 py-0.5', pillColors[resolved]),
                className
            )}
        >
            <span className={cn('h-2 w-2 shrink-0 rounded-full', dotColors[resolved])} aria-hidden="true" />
            {/* The label can be cut short in a narrow column; the tooltip keeps the whole text reachable. */}
            <span className={cn('truncate text-sm font-medium', withBackground ? textColors[resolved] : 'text-foreground')} title={label}>
                {label}
            </span>
        </span>
    )
}
