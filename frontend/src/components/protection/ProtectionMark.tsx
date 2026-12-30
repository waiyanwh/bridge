import { Lock, Unlock } from 'lucide-react'
import type { ProtectionInfo } from '@/api'
import { cn } from '@/lib/utils'
import { useMinutesLeft } from './useMinutesLeft'

interface ProtectionMarkProps {
    /** The context, or undefined while it is unknown. */
    info: ProtectionInfo | undefined
    className?: string
}

/** "Protected", or "Unlocked · 12 min" while changes are allowed. Nothing for a context that is not protected. */
export function ProtectionMark({ info, className }: ProtectionMarkProps) {
    const minutes = useMinutesLeft(info?.unlockedUntil)
    if (!info?.protected) return null
    const Icon = minutes > 0 ? Unlock : Lock
    return (
        <span
            className={cn(
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium',
                minutes > 0 ? 'text-status-warning' : 'text-status-info',
                className,
            )}
        >
            <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
            {minutes > 0 ? (
                // Room for two digits from the start: going from 10 to 9 must not move anything.
                <span>Unlocked · <span className="inline-block min-w-[2ch] text-right tabular-nums">{minutes}</span> min</span>
            ) : 'Protected'}
        </span>
    )
}
