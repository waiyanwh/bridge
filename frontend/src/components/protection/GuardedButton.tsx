import { forwardRef, type MouseEvent } from 'react'
import { Lock, type LucideIcon } from 'lucide-react'
import { Button, type ButtonProps } from '@/components/ui/button'
import { useProtectionGate } from '@/context/ProtectionContext'

interface GuardedButtonProps extends Omit<ButtonProps, 'asChild'> {
    /** Shown before the label. A lock takes its place while the cluster is locked. */
    icon?: LucideIcon
}

/**
 * A button for an action that changes the cluster. While the cluster is locked it asks to unlock it
 * instead of acting, and says so. After unlocking, the user presses it again.
 */
export const GuardedButton = forwardRef<HTMLButtonElement, GuardedButtonProps>(
    ({ icon, onClick, children, title, ...props }, ref) => {
        const { locked, requestUnlock } = useProtectionGate()
        const Icon = locked ? Lock : icon

        const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
            if (!locked) {
                onClick?.(event)
                return
            }
            // A submit button must not submit its form either.
            event.preventDefault()
            requestUnlock()
        }

        return (
            <Button
                ref={ref}
                {...props}
                onClick={handleClick}
                title={locked ? 'This cluster is protected. Unlock it to make changes.' : title}
            >
                {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                {children}
                {locked ? <span className="sr-only"> (protected)</span> : null}
            </Button>
        )
    },
)
GuardedButton.displayName = 'GuardedButton'
