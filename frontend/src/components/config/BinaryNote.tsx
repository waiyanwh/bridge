import type { ReactNode } from 'react'
import { formatCount } from '@/lib/format'

const BYTE_NOUN = { one: 'byte', other: 'bytes' }

/** Stands in for a value that is not text. `children` says how to get at its content. */
export function BinaryNote({ size, children }: { size: number; children: ReactNode }) {
    return (
        <p className="px-3 py-2 text-xs text-muted-foreground">
            <span className="tabular-nums text-foreground">Binary value, {formatCount(size, BYTE_NOUN)}.</span>{' '}
            {children}
        </p>
    )
}
