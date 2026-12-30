import { AlertTriangle, CheckCircle2, Circle, Info, Loader2, XCircle, type LucideIcon } from 'lucide-react'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import type { StatusTone } from '@/lib/status'
import { cn } from '@/lib/utils'

export type { StatusTone } from '@/lib/status'

interface StatusBadgeProps {
    tone: StatusTone
    label: string
    /** Replaces the icon with a spinner while the status is being determined. */
    loading?: boolean
    className?: string
    title?: string
}

const toneConfig: Record<StatusTone, { variant: NonNullable<BadgeProps['variant']>; icon: LucideIcon }> = {
    success: { variant: 'success', icon: CheckCircle2 },
    warning: { variant: 'warning', icon: AlertTriangle },
    danger: { variant: 'error', icon: XCircle },
    info: { variant: 'info', icon: Info },
    neutral: { variant: 'secondary', icon: Circle },
}

/** Status as a pill with an icon. The icon carries the meaning for people who cannot rely on colour. */
export function StatusBadge({ tone, label, loading = false, className, title }: StatusBadgeProps) {
    const { variant, icon } = toneConfig[tone]
    const Icon = loading ? Loader2 : icon
    return (
        <Badge variant={variant} className={cn('gap-1.5', className)} title={title}>
            <Icon className={cn('h-3 w-3 shrink-0', loading && 'animate-spin')} aria-hidden="true" />
            <span className="truncate">{label}</span>
        </Badge>
    )
}
