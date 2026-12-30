import { Compass } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/state'

export function NotFoundPage() {
    const { pathname } = useLocation()
    return (
        <EmptyState
            icon={Compass}
            title="Page not found"
            description={
                <>
                    Bridge has no page at <span className="font-mono text-foreground">{pathname}</span>. It may have moved, or the link may be mistyped.
                </>
            }
            action={
                <Button asChild variant="outline" size="sm">
                    <Link to="/">Go to Overview</Link>
                </Button>
            }
        />
    )
}
