import * as React from 'react'
import { Check, Copy } from 'lucide-react'
import { Button, type ButtonProps } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { copyText } from '@/lib/clipboard'
import { cn } from '@/lib/utils'

interface CopyButtonProps extends Omit<ButtonProps, 'children' | 'value'> {
    /** Text to copy, or a function that produces it when clicked. */
    value: string | (() => string)
    /** What is being copied, for the accessible name: "Copy pod name". */
    label?: string
    /** Visible text. Without it the button is icon-only. */
    children?: React.ReactNode
}

/** Copies text and confirms in place for a moment. The button keeps its size in both states. */
export const CopyButton = React.forwardRef<HTMLButtonElement, CopyButtonProps>(
    ({ value, label = 'Copy', children, className, variant = 'ghost', size, onClick, ...props }, ref) => {
        const [copied, setCopied] = React.useState(false)
        const timer = React.useRef<number>()

        React.useEffect(() => () => window.clearTimeout(timer.current), [])

        const handleClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
            onClick?.(event)
            const ok = await copyText(typeof value === 'function' ? value() : value)
            if (!ok) {
                toast.error("Couldn't copy to the clipboard", { description: 'Select the text and copy it manually.' })
                return
            }
            setCopied(true)
            window.clearTimeout(timer.current)
            timer.current = window.setTimeout(() => setCopied(false), 1500)
        }

        const Icon = copied ? Check : Copy
        return (
            <Button
                ref={ref}
                variant={variant}
                size={size ?? (children ? 'sm' : 'icon-sm')}
                className={cn(!children && 'text-muted-foreground', className)}
                aria-label={children ? undefined : label}
                {...props}
                onClick={handleClick}
            >
                <Icon className={cn('h-3.5 w-3.5', copied && 'text-status-success')} aria-hidden="true" />
                {children}
                <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
            </Button>
        )
    }
)
CopyButton.displayName = 'CopyButton'
