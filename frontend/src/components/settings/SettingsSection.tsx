import { useId, type ReactNode } from 'react'

/** A titled group of settings. */
export function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
    const titleId = useId()
    return (
        <section aria-labelledby={titleId} className="rounded-lg border bg-card text-card-foreground">
            <h2 id={titleId} className="border-b px-4 py-3 text-sm font-semibold">{title}</h2>
            <div className="divide-y">{children}</div>
        </section>
    )
}

interface SettingRowProps {
    label: string
    /** One line saying what the setting does. */
    description: string
    /**
     * The control. It gets the ids to wire itself up: `controlId` for an element the label can
     * point at (a select, a switch), `labelId` and `descriptionId` for a group that needs `aria-labelledby`.
     */
    children: (ids: { controlId: string; labelId: string; descriptionId: string }) => ReactNode
    /** `true` when the control is a group of inputs rather than one input, so the label is not a `<label>`. */
    group?: boolean
}

/** One setting: its name and what it does on the left, the control on the right (below, on a narrow screen). */
export function SettingRow({ label, description, children, group = false }: SettingRowProps) {
    const id = useId()
    const ids = { controlId: `${id}control`, labelId: `${id}label`, descriptionId: `${id}description` }
    return (
        <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <div className="min-w-0">
                {group ? (
                    <p id={ids.labelId} className="text-sm font-medium">{label}</p>
                ) : (
                    <label id={ids.labelId} htmlFor={ids.controlId} className="text-sm font-medium">{label}</label>
                )}
                <p id={ids.descriptionId} className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>
            </div>
            <div className="flex shrink-0 items-center">{children(ids)}</div>
        </div>
    )
}
