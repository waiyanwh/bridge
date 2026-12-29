import { useId } from 'react'
import type { LucideIcon } from 'lucide-react'

export interface SegmentedOption<T extends string> {
    value: T
    label: string
    icon?: LucideIcon
}

interface SegmentedControlProps<T extends string> {
    value: T
    onChange: (value: T) => void
    options: ReadonlyArray<SegmentedOption<T>>
    /** Id of the element that names the group. */
    labelledBy: string
    describedBy?: string
}

/**
 * A few mutually exclusive choices, all visible. Native radio buttons underneath, so the arrow
 * keys move the selection and it is announced as a radio group. The selection does not animate:
 * the setting it changes is already visible on the whole page.
 * Taller on touch screens, where 32px is too small to hit reliably.
 */
export function SegmentedControl<T extends string>({ value, onChange, options, labelledBy, describedBy }: SegmentedControlProps<T>) {
    const name = useId()
    return (
        <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="inline-flex max-w-full rounded-md border bg-muted p-0.5">
            {options.map(({ value: optionValue, label, icon: Icon }) => (
                <label key={optionValue} className="relative min-w-0 cursor-pointer">
                    <input
                        type="radio"
                        name={name}
                        value={optionValue}
                        checked={value === optionValue}
                        onChange={() => onChange(optionValue)}
                        className="peer sr-only"
                    />
                    <span className="flex h-8 items-center gap-1.5 [@media(pointer:coarse)]:h-10 rounded-[5px] px-3 text-sm font-medium text-muted-foreground hover:text-foreground peer-checked:bg-background peer-checked:text-foreground peer-checked:shadow-sm peer-focus-visible:ring-2 peer-focus-visible:ring-ring">
                        {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : null}
                        <span className="truncate">{label}</span>
                    </span>
                </label>
            ))}
        </div>
    )
}
