import { ExternalLink } from 'lucide-react'
import { Capped } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { toast } from '@/components/ui/toast'
import { Tooltip } from '@/components/ui/tooltip'
import type { Noun } from '@/lib/format'
import { openExternal } from '@/lib/shell'

export interface AddressEntry {
    /** The address itself: a host name or an IP. */
    value: string
    /** What the address is, in a few words. Shown under it. */
    caption?: string
    /** Page to open in the browser. Leave it out for addresses that are not web pages. */
    url?: string
}

interface AddressListProps {
    entries: AddressEntry[]
}

const ADDRESS_NOUN: Noun = { one: 'address', other: 'addresses' }
/** Addresses rendered at first. */
const INITIAL_ADDRESSES = 20

/**
 * Host names and IPs, one per row with a copy button, the way `ImageList` shows images. They wrap
 * rather than truncate: the end of a load balancer host name is what tells two of them apart.
 */
export function AddressList({ entries }: AddressListProps) {
    return (
        <Capped items={entries} limit={INITIAL_ADDRESSES} noun={ADDRESS_NOUN}>
            {(visible) => (
                <ul className="divide-y rounded-md border bg-surface">
                    {visible.map((entry, index) => (
                        <li key={`${entry.value}-${index}`} className="flex items-center justify-between gap-2 py-1.5 pl-3 pr-1.5">
                            <div className="min-w-0 py-1">
                                <p className="font-mono text-xs [overflow-wrap:anywhere]">{entry.value}</p>
                                {entry.caption ? <p className="mt-0.5 text-xs text-muted-foreground">{entry.caption}</p> : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                                {entry.url ? <OpenLink url={entry.url} /> : null}
                                <CopyButton value={entry.value} label="Copy address" />
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </Capped>
    )
}

/** Opens a page in the browser. */
export function OpenLink({ url }: { url: string }) {
    const open = () => {
        openExternal(url).catch((error: Error) => {
            toast.error("Couldn't open the link", { description: error.message })
        })
    }
    return (
        <Tooltip content={url} asChild>
            <Button variant="ghost" size="sm" className="gap-1 px-2 text-xs" onClick={open} aria-label={`Open ${url}`}>
                Open
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </Button>
        </Tooltip>
    )
}
