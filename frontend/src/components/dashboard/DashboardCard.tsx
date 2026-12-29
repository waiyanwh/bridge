import { useId, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface DashboardCardProps {
    title: string
    /** Sits at the right of the title: a status badge or a link. */
    action?: ReactNode
    children: ReactNode
    className?: string
}

/** One titled panel of the overview. The title is the section heading, so the page reads in order to a screen reader. */
export function DashboardCard({ title, action, children, className }: DashboardCardProps) {
    const titleId = useId()
    return (
        <section aria-labelledby={titleId} className={cn('min-w-0 rounded-lg border bg-card text-card-foreground', className)}>
            <div className="flex min-h-12 items-center justify-between gap-3 border-b px-4 py-2">
                <h2 id={titleId} className="min-w-0 truncate text-sm font-semibold">{title}</h2>
                {action ? <div className="flex shrink-0 items-center">{action}</div> : null}
            </div>
            {children}
        </section>
    )
}
