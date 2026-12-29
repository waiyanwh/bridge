import { useId } from 'react'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { formatNumber } from '@/lib/format'

interface SystemEntriesToggleProps {
    /** True while the built-in entries are hidden. */
    hidden: boolean
    onHiddenChange: (hidden: boolean) => void
    /** How many entries the switch affects, once the list has loaded. */
    count: number | undefined
    /** What the entries are, in the plural: "roles", "bindings". */
    noun: string
}

/**
 * Toolbar switch for the cluster-scoped RBAC lists, where the entries Kubernetes maintains itself
 * (`system:…`) outnumber everything else. The count is part of the label, so it is clear how much
 * the switch hides without toggling it.
 */
export function SystemEntriesToggle({ hidden, onHiddenChange, count, noun }: SystemEntriesToggleProps) {
    const id = useId()
    return (
        // The label comes first: when the count arrives it grows away from the switch, which stays put.
        <div className="flex h-9 items-center justify-between gap-2 sm:justify-end">
            <Label htmlFor={id} className="whitespace-nowrap font-normal text-muted-foreground">
                Hide <span className="font-mono text-[0.8125rem]">system:</span> {noun}
                {count === undefined ? null : <span className="tabular-nums"> ({formatNumber(count)})</span>}
            </Label>
            <Switch id={id} checked={hidden} onCheckedChange={onHiddenChange} />
        </div>
    )
}
