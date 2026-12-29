import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { DashboardStats } from '@/api'
import { Skeleton } from '@/components/ui/skeleton'
import { appRoutes } from '@/routes'
import { DashboardCard } from './DashboardCard'
import { accessFigure, namespacesFigure, nodesFigure, type Figure } from './figures'

/** The pages to offer, in order, with the figure the dashboard API reports for them, if it reports one. */
const LINKS: ReadonlyArray<{ to: string; figure?: (stats: DashboardStats) => Figure }> = [
    { to: '/nodes', figure: nodesFigure },
    { to: '/namespaces', figure: namespacesFigure },
    { to: '/team-access', figure: accessFigure },
    { to: '/pods' },
    { to: '/deployments' },
    { to: '/events' },
]

interface ResourceLinksProps {
    stats: DashboardStats | undefined
    /** True while the first answer is on its way. The links work without the figures, so a failure just leaves them out. */
    isLoading: boolean
}

/** Where to go next. */
export function ResourceLinks({ stats, isLoading }: ResourceLinksProps) {
    return (
        <DashboardCard title="Go to">
            <ul className="divide-y">
                {LINKS.map(({ to, figure }) => {
                    // Names and icons come from the route table, so they always match the navigation.
                    const route = appRoutes.find((candidate) => candidate.path === to)
                    if (!route) return null
                    const Icon = route.icon
                    const { value, detail } = stats && figure ? figure(stats) : {}
                    return (
                        <li key={to}>
                            <Link
                                to={to}
                                onPointerEnter={route.preload}
                                onFocus={route.preload}
                                className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                <span className="shrink-0 font-medium">{route.label}</span>
                                <span className="ml-auto flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 tabular-nums">
                                    {figure && isLoading ? <Skeleton className="h-4 w-16 self-center" /> : null}
                                    {value ? <span className="shrink-0 font-medium">{value}</span> : null}
                                    {detail ? <span className="min-w-0 text-right text-xs text-muted-foreground">{detail}</span> : null}
                                </span>
                                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            </Link>
                        </li>
                    )
                })}
            </ul>
        </DashboardCard>
    )
}
