import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { cn } from '@/lib/utils'

export interface Crumb {
    label: string
    /** Where the crumb leads. Leave out for a level that has no page of its own. */
    to?: string
    /** Render the label in the monospace face, for identifiers such as API groups. */
    mono?: boolean
}

/**
 * The way back from a detail page: the pages above it, in order. The page's own title follows
 * as its heading, so it is not repeated here.
 */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
    return (
        <nav aria-label="Breadcrumb" className="mb-2">
            <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground">
                {items.map((item) => (
                    <li key={`${item.to ?? ''}/${item.label}`} className="flex min-w-0 items-center gap-1.5">
                        {item.to ? (
                            <Link
                                to={item.to}
                                title={item.label}
                                className={cn(
                                    'inline-flex min-w-0 items-center rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                                    item.mono && 'font-mono text-[0.8125rem]',
                                )}
                            >
                                <span className="truncate">{item.label}</span>
                            </Link>
                        ) : (
                            <span className={item.mono ? 'min-w-0 truncate font-mono text-[0.8125rem]' : 'min-w-0 truncate'} title={item.label}>
                                {item.label}
                            </span>
                        )}
                        <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </li>
                ))}
            </ol>
        </nav>
    )
}
