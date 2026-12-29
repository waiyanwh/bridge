import type { LabelSelectorInfo } from '@/api'
import { selectorTerms } from './selectors'

/** A label selector as chips, in the look of `KeyValueList`. Renders nothing for an empty selector: say what that means instead. */
export function SelectorTerms({ selector }: { selector: LabelSelectorInfo | undefined }) {
    const terms = selectorTerms(selector)
    if (terms.length === 0) return null
    return (
        <ul className="flex min-w-0 flex-wrap items-start gap-1.5">
            {terms.map((term) => (
                <li key={term} className="max-w-full rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere]">
                    {term}
                </li>
            ))}
        </ul>
    )
}
