import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent, type MutableRefObject } from 'react'
import type { BridgeAccessUser } from '@/api'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { ClusterTarget } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { InlineAlert } from '@/components/ui/state'
import { useCreateAccess, useNamespaces } from '@/hooks'
import { formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
    ACCESS_LEVELS,
    CLEANUP_INTERVAL_MINUTES,
    DEFAULT_DURATION,
    DURATION_OPTIONS,
    formatSpan,
    NO_EXPIRY,
    normalizeGrantName,
    parseGrantTime,
    RESOURCE_OPTIONS,
    resourcesFor,
    validateGrantName,
    type AccessLevelId,
} from './grants'
import { KubeconfigPanel } from './KubeconfigPanel'
import { useMinuteClock } from './useMinuteClock'

interface GrantAccessDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Moves focus back to the control that opened the dialog, once it has closed. */
    returnFocus: () => void
    /** The grants that exist, so a name that is taken is refused before anything is sent. */
    grants: BridgeAccessUser[]
}

/** What the result step shows. It holds the kubeconfig, so it never leaves the dialog's state. */
interface IssuedAccess {
    name: string
    namespace: string
    kubeconfig: string
    expiresAt?: string
    levelLabel: string
    resources: string[]
    tokenSecret: string
}

/** Grants a teammate access to one namespace, then shows the kubeconfig to hand over. */
export function GrantAccessDialog({ open, onOpenChange, returnFocus, grants }: GrantAccessDialogProps) {
    // A grant that is being created cannot be cancelled; stay until its outcome is on screen.
    const pending = useRef(false)
    return (
        <Dialog open={open} onOpenChange={(next) => (!next && pending.current ? undefined : onOpenChange(next))}>
            <DialogContent
                className="max-w-xl"
                // A stray click beside the dialog must not throw away the form, or a kubeconfig that was just issued.
                onInteractOutside={(event) => event.preventDefault()}
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    returnFocus()
                }}
            >
                {/* Mounted with the dialog: the form is fresh every time, and the kubeconfig is gone when it closes. */}
                <GrantAccessFlow grants={grants} pending={pending} onDone={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    )
}

interface FlowProps {
    grants: BridgeAccessUser[]
    pending: MutableRefObject<boolean>
    onDone: () => void
}

function GrantAccessFlow({ grants, pending, onDone }: FlowProps) {
    const [issued, setIssued] = useState<IssuedAccess | null>(null)
    return issued
        ? <GrantResult issued={issued} onDone={onDone} />
        : <GrantForm grants={grants} pending={pending} onIssued={setIssued} onCancel={onDone} />
}

// A namespace is a DNS label. Only used when the namespaces cannot be listed and one is typed in.
const NAMESPACE_PATTERN = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/
const NO_NAMESPACES: string[] = []
const mono = 'font-mono text-[0.8125rem]'
const choice = 'h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

/**
 * Reads an input whose text is rewritten while typing. The rewritten text is put in the field
 * here, with the caret where it was; left to React, the caret would jump to the end.
 */
function rewriteInput(event: ChangeEvent<HTMLInputElement>, rewrite: (value: string) => string): string {
    const input = event.target
    const value = rewrite(input.value)
    if (value !== input.value) {
        const caret = input.selectionStart
        input.value = value
        input.setSelectionRange(caret, caret)
    }
    return value
}

interface FormProps {
    grants: BridgeAccessUser[]
    pending: MutableRefObject<boolean>
    onIssued: (issued: IssuedAccess) => void
    onCancel: () => void
}

function GrantForm({ grants, pending, onIssued, onCancel }: FormProps) {
    const nameId = useId()
    const namespaceId = useId()
    const durationId = useId()
    const levelId = useId()
    const resourcesId = useId()

    const [name, setName] = useState('')
    const [nameTouched, setNameTouched] = useState(false)
    const [namespaceValue, setNamespace] = useState('')
    const [duration, setDuration] = useState(DEFAULT_DURATION)
    const [level, setLevel] = useState<AccessLevelId>('read')
    const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
    // Errors of untouched fields stay quiet until the first attempt to submit.
    const [attempted, setAttempted] = useState(false)

    const create = useCreateAccess()
    const namespacesQuery = useNamespaces()
    const namespaces = namespacesQuery.data?.namespaces ?? NO_NAMESPACES
    // People limited to a few namespaces cannot list them; they type the one they may use.
    // A list that has loaded stays in use when a later refresh of it fails.
    const typeNamespace = namespacesQuery.data ? namespaces.length === 0 : namespacesQuery.isError
    // A choice that has left the list (the namespace was deleted) is no choice any more.
    const namespace = typeNamespace || namespaces.includes(namespaceValue) ? namespaceValue : ''

    useEffect(() => {
        pending.current = create.isPending
        return () => {
            pending.current = false
        }
    }, [create.isPending, pending])

    const taken = name !== '' && namespace !== '' && grants.some((grant) => grant.name === name && grant.namespace === namespace)
    const nameProblem = validateGrantName(name)
    const nameError = taken
        ? `A grant named ${name} already exists in ${namespace}. Revoke it first, or choose another name.`
        : (attempted || nameTouched) ? nameProblem : null
    const namespaceProblem = namespace === ''
        ? 'Choose a namespace.'
        : typeNamespace && !NAMESPACE_PATTERN.test(namespace)
            ? 'Enter a namespace name: lowercase letters, digits and hyphens.'
            : null
    const namespaceError = attempted || (typeNamespace && namespace !== '') ? namespaceProblem : null
    const resourcesError = attempted && selected.size === 0 ? 'Select at least one resource.' : null

    const noExpiry = duration === NO_EXPIRY
    const durationLabel = DURATION_OPTIONS.find((option) => option.value === duration)?.label ?? duration
    const activeLevel = ACCESS_LEVELS.find((option) => option.id === level) ?? ACCESS_LEVELS[0]

    const toggleResource = (id: string) => {
        setSelected((current) => {
            const next = new Set(current)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        setAttempted(true)
        // Take the user to the first thing that needs fixing.
        const firstInvalid = nameProblem || taken ? nameId : namespaceProblem ? namespaceId : selected.size === 0 ? `${resourcesId}-${RESOURCE_OPTIONS[0].id}` : null
        if (firstInvalid) {
            document.getElementById(firstInvalid)?.focus()
            return
        }
        const resources = resourcesFor(selected)
        create.mutate(
            { userLabel: name, namespace, duration, permissions: { resources, verbs: activeLevel.verbs } },
            {
                onSuccess: (response) => {
                    // The form unmounts now; drop the response from the mutation so the dialog's state is its only holder.
                    create.reset()
                    onIssued({
                        name,
                        namespace,
                        kubeconfig: response.kubeconfig,
                        expiresAt: response.expiresAt,
                        levelLabel: activeLevel.label,
                        resources,
                        tokenSecret: `${name}-token`,
                    })
                },
            },
        )
    }

    return (
        <form onSubmit={handleSubmit} className="grid min-w-0 gap-4" noValidate>
            <DialogHeader>
                <DialogTitle>Grant access</DialogTitle>
                <DialogDescription>
                    Bridge creates a service account, a role and a role binding in one namespace, and gives you a
                    kubeconfig that acts as that service account.
                </DialogDescription>
            </DialogHeader>

            <div className="grid gap-1.5">
                <Label htmlFor={nameId}>Name</Label>
                <Input
                    id={nameId}
                    value={name}
                    onChange={(event) => setName(rewriteInput(event, normalizeGrantName))}
                    onBlur={() => setNameTouched(true)}
                    placeholder="frontend-dev"
                    className="font-mono"
                    autoComplete="off"
                    spellCheck={false}
                    // Longer input is allowed in, so the message can say why it will not do.
                    maxLength={253}
                    aria-invalid={Boolean(nameError)}
                    aria-describedby={`${nameId}-hint`}
                    autoFocus
                />
                <p id={`${nameId}-hint`} className={cn('min-h-8 text-xs [overflow-wrap:anywhere]', nameError ? 'text-status-danger' : 'text-muted-foreground')}>
                    {nameError ?? 'Who or what gets the access. Lowercase letters, digits and hyphens; the objects Bridge creates are named after it.'}
                </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid min-w-0 content-start gap-1.5">
                    <Label htmlFor={namespaceId}>Namespace</Label>
                    {typeNamespace ? (
                        <Input
                            id={namespaceId}
                            value={namespace}
                            onChange={(event) => setNamespace(rewriteInput(event, (value) => value.trim().toLowerCase()))}
                            placeholder="Namespace name"
                            className="font-mono"
                            autoComplete="off"
                            spellCheck={false}
                            aria-invalid={Boolean(namespaceError)}
                            aria-describedby={`${namespaceId}-hint`}
                        />
                    ) : (
                        <Select value={namespace} onValueChange={setNamespace} disabled={namespacesQuery.isPending}>
                            <SelectTrigger
                                id={namespaceId}
                                className={cn(namespace && 'font-mono text-[0.8125rem]')}
                                aria-invalid={Boolean(namespaceError)}
                                aria-describedby={`${namespaceId}-hint`}
                            >
                                <SelectValue placeholder={namespacesQuery.isPending ? 'Loading namespaces…' : 'Choose a namespace'} />
                            </SelectTrigger>
                            <SelectContent className="max-w-[--radix-select-content-available-width]">
                                {namespaces.map((option) => (
                                    <SelectItem key={option} value={option} className={mono} title={option}>{option}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                    <p id={`${namespaceId}-hint`} className={cn('text-xs', namespaceError ? 'text-status-danger' : 'text-muted-foreground')}>
                        {namespaceError ?? (typeNamespace
                            ? "Bridge couldn't list namespaces. Type the one to grant access to."
                            : 'The access works in this namespace only.')}
                    </p>
                </div>

                <div className="grid min-w-0 content-start gap-1.5">
                    <Label htmlFor={durationId}>Expires after</Label>
                    <Select value={duration} onValueChange={setDuration}>
                        <SelectTrigger id={durationId} aria-describedby={`${durationId}-hint`}>
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {DURATION_OPTIONS.map((option) => (
                                <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p id={`${durationId}-hint`} className={cn('text-xs sm:min-h-12', noExpiry ? 'text-status-warning' : 'text-muted-foreground')}>
                        {noExpiry
                            ? 'The token never expires and is kept in a secret in the namespace. It works until you revoke the grant.'
                            : `The token stops working after ${durationLabel}. Bridge then deletes the grant, within ${CLEANUP_INTERVAL_MINUTES} minutes if it is running on this cluster.`}
                    </p>
                </div>
            </div>

            <fieldset className="grid min-w-0 gap-1.5">
                <legend className="mb-1.5 text-sm font-medium leading-none">Access level</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                    {ACCESS_LEVELS.map((option) => (
                        <label
                            key={option.id}
                            className={cn(
                                'flex min-w-0 cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 transition-colors hover:bg-accent/60',
                                level === option.id && 'border-primary bg-accent/60',
                            )}
                        >
                            <input
                                type="radio"
                                name={levelId}
                                value={option.id}
                                checked={level === option.id}
                                onChange={() => setLevel(option.id)}
                                className={cn(choice, 'mt-0.5')}
                            />
                            <span className="min-w-0">
                                <span className="block text-sm font-medium">{option.label}</span>
                                <span className="mt-0.5 block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                                    {option.verbs.join(', ')}
                                </span>
                            </span>
                        </label>
                    ))}
                </div>
            </fieldset>

            <fieldset className="grid min-w-0 gap-1.5" aria-describedby={`${resourcesId}-hint`}>
                <legend className="mb-1.5 text-sm font-medium leading-none">Resources</legend>
                <div className="grid gap-x-3 gap-y-0.5 rounded-md border bg-surface p-2 sm:grid-cols-2">
                    {RESOURCE_OPTIONS.map((option) => (
                        <label key={option.id} className="flex min-w-0 cursor-pointer items-start gap-2 rounded px-1.5 py-1.5 hover:bg-accent/60">
                            <input
                                id={`${resourcesId}-${option.id}`}
                                type="checkbox"
                                checked={selected.has(option.id)}
                                onChange={() => toggleResource(option.id)}
                                className={cn(choice, 'mt-0.5')}
                            />
                            <span className="min-w-0">
                                <span className="block text-sm">{option.label}</span>
                                <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                                    {option.resources.join(', ')}
                                </span>
                                {option.caution ? <span className="block text-xs text-status-warning">{option.caution}</span> : null}
                            </span>
                        </label>
                    ))}
                </div>
                <p id={`${resourcesId}-hint`} className={cn('min-h-8 text-xs', resourcesError ? 'text-status-danger' : 'text-muted-foreground')}>
                    {resourcesError ?? 'The access level applies to every selected resource. A shell in a pod, port forwarding and ingresses cannot be granted here.'}
                </p>
            </fieldset>

            {/* The namespace line is there from the start, so choosing one does not move the buttons. */}
            <ClusterTarget namespace={namespaceProblem ? 'Not chosen yet' : namespace} />

            {create.isError ? <InlineAlert>{create.error.message}</InlineAlert> : null}

            <DialogFooter>
                <Button type="button" variant="outline" onClick={onCancel} disabled={create.isPending}>Cancel</Button>
                <GuardedButton type="submit" loading={create.isPending}>Grant access</GuardedButton>
            </DialogFooter>
        </form>
    )
}

function GrantResult({ issued, onDone }: { issued: IssuedAccess; onDone: () => void }) {
    const now = useMinuteClock()
    const expires = parseGrantTime(issued.expiresAt)

    // On a small screen the form was scrolled down to its submit button; the result starts at its title.
    const root = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        root.current?.closest('[role="dialog"]')?.scrollTo(0, 0)
    }, [])

    return (
        <div ref={root} className="grid min-w-0 gap-4">
            <DialogHeader>
                <DialogTitle>Access granted to {issued.name}</DialogTitle>
                <DialogDescription>
                    Hand this kubeconfig to the person or system that needs the access. It works in one namespace of this cluster.
                </DialogDescription>
            </DialogHeader>

            <ClusterTarget namespace={issued.namespace} />

            <dl className="grid grid-cols-[minmax(5rem,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-muted-foreground">Expires</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                    {expires === null
                        ? 'Never. The access lasts until you revoke it.'
                        : `${formatDateTime(issued.expiresAt)} (${formatSpan(expires - now)} from now)`}
                </dd>
                <dt className="text-muted-foreground">Allows</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                    {issued.levelLabel} on <span className={mono}>{issued.resources.join(', ')}</span>
                </dd>
            </dl>

            <KubeconfigPanel kubeconfig={issued.kubeconfig} grantName={issued.name} />

            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                <li>Anyone who has this kubeconfig has this access, until it expires or you revoke the grant.</li>
                {expires === null ? (
                    <li>
                        The token is kept in secret <span className="font-mono">{issued.tokenSecret}</span> in the namespace.
                        You can get the kubeconfig again from the grant's details.
                    </li>
                ) : (
                    <>
                        <li>Bridge forgets the kubeconfig when you close this dialog. While the grant has more than 10 minutes left, you can issue another one from its details.</li>
                        <li>A cluster that limits how long tokens may live can end this one before the grant expires.</li>
                    </>
                )}
            </ul>

            <DialogFooter>
                <Button onClick={onDone}>Done</Button>
            </DialogFooter>
        </div>
    )
}
