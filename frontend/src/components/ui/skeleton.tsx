import { cn } from '@/lib/utils'

/** Placeholder with the size of the content it stands in for, so nothing moves when the content arrives. */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
    return <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />
}
