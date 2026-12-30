import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { onContextProtected } from '@/api'
import { UnlockDialog, type UnlockTarget } from '@/components/protection/UnlockDialog'
import { useMinutesLeft } from '@/components/protection/useMinutesLeft'
import { toast } from '@/components/ui/toast'
import { useActiveContextInfo, useCheckContext, useCluster } from '@/context/ClusterContext'
import { describeContext } from '@/lib/format'

export interface ProtectionGate {
    /** True while changes to the connected cluster are refused. */
    locked: boolean
    /** Asks the user to unlock the connected cluster. It does not run anything afterwards. */
    requestUnlock: () => void
}

/**
 * Without a provider (a component on its own in a test) nothing is locked. That is safe: this only decides
 * what the interface offers, the backend is what refuses a change.
 */
const ProtectionContext = createContext<ProtectionGate>({ locked: false, requestUnlock: () => {} })

/** For every control that changes the cluster. Prefer `GuardedButton`, which does the rest. */
export function useProtectionGate(): ProtectionGate {
    return useContext(ProtectionContext)
}

export function ProtectionProvider({ children }: { children: ReactNode }) {
    const { contexts } = useCluster()
    const active = useActiveContextInfo()
    const checkContext = useCheckContext()
    const minutes = useMinutesLeft(active?.unlockedUntil)
    const locked = Boolean(active?.protected) && minutes === 0

    const [open, setOpen] = useState(false)
    // Kept while the dialog closes, so its text does not change on the way out.
    const [target, setTarget] = useState<UnlockTarget | null>(null)

    // Read when an unlock is asked for, possibly from a toast that has been on screen for a while.
    const latest = useRef({ contexts, active })
    useEffect(() => {
        latest.current = { contexts, active }
    })

    const openDialog = useCallback((contextName: string | undefined) => {
        const entry = contextName === undefined
            ? latest.current.active
            : latest.current.contexts.find((context) => context.name === contextName)
        const name = contextName ?? entry?.name
        if (!name) return
        setTarget({ contextName: name, clusterName: entry?.cluster })
        setOpen(true)
    }, [])

    useEffect(() => {
        onContextProtected((contextName) => {
            // This window did not know: it was locked elsewhere, or the time has just run out.
            checkContext()
            const entry = latest.current.contexts.find((context) => context.name === contextName) ?? latest.current.active
            const name = contextName ?? entry?.name
            toast.error(name ? `${describeContext(name, entry?.cluster).title} is protected` : 'This cluster is protected', {
                id: 'context-protected',
                description: 'Nothing was changed. Unlock it for a limited time, then try again.',
                duration: 10_000,
                action: { label: 'Unlock', onClick: () => openDialog(name) },
            })
        })
        return () => onContextProtected(undefined)
    }, [checkContext, openDialog])

    const gate = useMemo<ProtectionGate>(() => ({ locked, requestUnlock: () => openDialog(undefined) }), [locked, openDialog])

    return (
        <ProtectionContext.Provider value={gate}>
            {children}
            {target ? <UnlockDialog target={target} open={open} onOpenChange={setOpen} /> : null}
        </ProtectionContext.Provider>
    )
}
