import { cn } from '@/lib/utils'

/** A keyboard key, for shortcut hints. */
export function Kbd({ className, ...props }: React.HTMLAttributes<HTMLElement>) {
    return (
        <kbd
            className={cn(
                'inline-flex h-5 min-w-5 items-center justify-center rounded border bg-muted px-1 font-sans text-[0.6875rem] font-medium text-muted-foreground',
                className
            )}
            {...props}
        />
    )
}

const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** The platform's command modifier: ⌘ on Apple devices, Ctrl elsewhere. */
export const MOD_KEY = isApple ? '⌘' : 'Ctrl'
