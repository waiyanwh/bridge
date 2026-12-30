import type { ReactNode } from 'react'

/*
 * What the storage API's codes and settings mean, in one place for the tables and the sheets.
 * The meanings follow the Kubernetes documentation for persistent volumes and storage classes.
 */

/** The list API shortens access modes the way `kubectl` does; these are the names in a manifest. */
const ACCESS_MODES: Record<string, { name: string; meaning: string }> = {
    RWO: { name: 'ReadWriteOnce', meaning: 'Read and write, mounted by one node at a time.' },
    ROX: { name: 'ReadOnlyMany', meaning: 'Read only, mounted by many nodes.' },
    RWX: { name: 'ReadWriteMany', meaning: 'Read and write, mounted by many nodes.' },
    RWOP: { name: 'ReadWriteOncePod', meaning: 'Read and write, mounted by a single pod.' },
}

/** `RWO` → `ReadWriteOnce`. A mode the API does not shorten is returned as it is. */
export function accessModeName(code: string): string {
    return ACCESS_MODES[code]?.name ?? code
}

/** What happens to a volume once its claim is deleted. */
export const VOLUME_RECLAIM_MEANING: Record<string, string> = {
    Retain: 'The volume and its data are kept after the claim is deleted, until someone removes them.',
    Delete: 'The volume is deleted together with its claim.',
    Recycle: 'The volume is wiped and offered again after its claim is deleted. This policy is deprecated.',
}

/** The same policies, said about the volumes a storage class creates. */
export const CLASS_RECLAIM_MEANING: Record<string, string> = {
    Retain: 'Volumes it creates are kept, with their data, after their claim is deleted.',
    Delete: 'Volumes it creates are deleted together with their claim.',
}

export const BINDING_MODE_MEANING: Record<string, string> = {
    Immediate: 'A volume is created as soon as a claim is made.',
    WaitForFirstConsumer: 'A volume is created when a pod first uses the claim.',
}

/** A provisioner name that means "nobody creates volumes for this class". */
export const NO_PROVISIONER = 'kubernetes.io/no-provisioner'

/** A second, quieter line under a value that says what the value means. */
export function Hint({ children }: { children: ReactNode }) {
    return <span className="block text-xs text-muted-foreground">{children}</span>
}

/** A setting and what it means, or nothing when the setting is empty (the caller's `DetailItem` then says "None"). */
export function explained(value: string | undefined, meanings: Record<string, string>): ReactNode {
    if (!value) return null
    return (
        <>
            {value}
            {meanings[value] ? <Hint>{meanings[value]}</Hint> : null}
        </>
    )
}

/** Access modes by their full names, each with what it allows. Returns nothing for an empty list. */
export function accessModeList(modes: string[] | undefined | null): ReactNode {
    if (!modes || modes.length === 0) return null
    return (
        <ul className="space-y-1.5">
            {modes.map((mode) => (
                <li key={mode}>
                    {accessModeName(mode)}
                    {ACCESS_MODES[mode] ? <Hint>{ACCESS_MODES[mode].meaning}</Hint> : null}
                </li>
            ))}
        </ul>
    )
}
