import * as React from 'react'
import { AlertTriangle, Inbox, RotateCw, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { CLUSTER_UNAUTHORIZED, errorMessage, isApiError, isCredentialError } from '@/api'
import { eksClusterOf } from '@/components/aws/model'
import { Button } from '@/components/ui/button'
import { useCluster } from '@/context/ClusterContext'
import { cn } from '@/lib/utils'
import { CLOUD_ACCOUNTS_PATH } from '@/routes'

interface EmptyStateProps {
    icon?: LucideIcon
    title: string
    description?: React.ReactNode
    /** Usually one button that leads somewhere useful. */
    action?: React.ReactNode
    className?: string
    /** `sm` for panels and sheets, `md` (default) for a whole page or table. */
    size?: 'sm' | 'md'
}

/** What to show when there is nothing to show. Says why, and offers the next step when there is one. */
export function EmptyState({ icon: Icon = Inbox, title, description, action, className, size = 'md' }: EmptyStateProps) {
    return (
        <div
            className={cn(
                'flex flex-col items-center justify-center text-center',
                size === 'md' ? 'px-6 py-14' : 'px-4 py-8',
                className
            )}
        >
            <div className={cn('mb-3 rounded-full bg-muted text-muted-foreground', size === 'md' ? 'p-3' : 'p-2')}>
                <Icon className={size === 'md' ? 'h-6 w-6' : 'h-5 w-5'} strokeWidth={1.75} aria-hidden="true" />
            </div>
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            {description ? (
                <p className="mt-1 max-w-md text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</p>
            ) : null}
            {action ? <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
        </div>
    )
}

/** Bridge signs in to AWS and nowhere else, so its sign-in page only helps with an EKS cluster. */
function useCanSignIn(): boolean {
    const { context, cluster } = useCluster()
    return eksClusterOf(context ?? '', cluster) !== null
}

/** The reason of a failure. A cluster outside AWS takes its credentials from the kubeconfig, so there "sign in again" would mislead. */
function CredentialReason({ error }: { error: unknown }) {
    const canSignIn = useCanSignIn()
    const rejected = isApiError(error) && error.code === CLUSTER_UNAUTHORIZED
    return <>{rejected && !canSignIn ? 'The cluster rejected the credentials in your kubeconfig. Renew them, then retry.' : errorMessage(error)}</>
}

function SignInAgain() {
    if (!useCanSignIn()) return null
    return (
        // A link does not get the touch height that index.css gives to buttons.
        <Button asChild variant="outline" size="sm" className="[@media(pointer:coarse)]:min-h-11">
            <Link to={CLOUD_ACCOUNTS_PATH}>Sign in again</Link>
        </Button>
    )
}

interface ErrorStateProps {
    /** What failed, in the user's terms: "Couldn't load pods". */
    title: string
    /** What was thrown. Supplies the reason, and offers to sign in again when that is the way out. */
    error?: unknown
    /** The reason, for failures without an error object. */
    message?: string
    onRetry?: () => void
    isRetrying?: boolean
    action?: React.ReactNode
    className?: string
    size?: 'sm' | 'md'
}

/** A failed load. Always names what failed and offers a retry when one is possible. */
export function ErrorState({ title, error, message, onRetry, isRetrying = false, action, className, size = 'md' }: ErrorStateProps) {
    const credentials = isCredentialError(error)
    const reason = credentials ? <CredentialReason error={error} /> : message ?? (error ? errorMessage(error) : undefined)
    return (
        <div
            role="alert"
            className={cn(
                'flex flex-col items-center justify-center text-center',
                size === 'md' ? 'px-6 py-14' : 'px-4 py-8',
                className
            )}
        >
            <div className={cn('mb-3 rounded-full bg-status-danger/10 text-status-danger', size === 'md' ? 'p-3' : 'p-2')}>
                <AlertTriangle className={size === 'md' ? 'h-6 w-6' : 'h-5 w-5'} strokeWidth={1.75} aria-hidden="true" />
            </div>
            <h3 className="text-sm font-medium text-foreground">{title}</h3>
            {reason ? (
                <p className="mt-1 max-w-lg text-sm text-muted-foreground [overflow-wrap:anywhere]">{reason}</p>
            ) : null}
            {onRetry || action || credentials ? (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {onRetry ? (
                        <Button variant="outline" size="sm" onClick={onRetry} loading={isRetrying}>
                            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                            Retry
                        </Button>
                    ) : null}
                    {credentials ? <SignInAgain /> : null}
                    {action}
                </div>
            ) : null}
        </div>
    )
}

interface InlineAlertProps {
    tone?: 'danger' | 'warning' | 'info'
    children: React.ReactNode
    action?: React.ReactNode
    className?: string
}

const alertTones = {
    danger: 'border-status-danger/30 bg-status-danger/10 text-status-danger',
    warning: 'border-status-warning/30 bg-status-warning/10 text-status-warning',
    info: 'border-status-info/30 bg-status-info/10 text-status-info',
}

/** A one-line notice above content that is still usable, e.g. stale data after a failed refresh. */
export function InlineAlert({ tone = 'danger', children, action, className }: InlineAlertProps) {
    return (
        <div
            role={tone === 'danger' ? 'alert' : 'status'}
            className={cn('flex items-start gap-2 rounded-md border px-3 py-2 text-sm', alertTones[tone], className)}
        >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {/* On a phone the action goes under the text: next to it, the text would be a few words wide. */}
            <div className="flex min-w-0 flex-1 flex-col items-start gap-2 sm:flex-row">
                <div className="min-w-0 text-foreground [overflow-wrap:anywhere] sm:flex-1">{children}</div>
                {action ? <div className="shrink-0">{action}</div> : null}
            </div>
        </div>
    )
}

interface StaleNoticeProps {
    /** Why the last refresh failed. */
    error: unknown
    /** What the user is looking at: "Showing the last data Bridge received." */
    children: React.ReactNode
    onRetry?: () => void
    isRetrying?: boolean
    className?: string
}

/** Above data that is still shown although refreshing it failed. */
export function StaleNotice({ error, children, onRetry, isRetrying = false, className }: StaleNoticeProps) {
    const credentials = isCredentialError(error)
    return (
        <InlineAlert
            tone="warning"
            className={className}
            action={onRetry || credentials ? (
                <div className="flex gap-2">
                    {onRetry ? <Button variant="outline" size="sm" onClick={onRetry} loading={isRetrying}>Retry</Button> : null}
                    {credentials ? <SignInAgain /> : null}
                </div>
            ) : undefined}
        >
            {children} {credentials ? <CredentialReason error={error} /> : errorMessage(error)}
        </InlineAlert>
    )
}
