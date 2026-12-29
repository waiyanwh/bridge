import { useId, useState, type FormEvent } from 'react'
import type { BridgeSession } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useDeviceAuthorization, type DeviceAuthorizationTarget } from '@/hooks'
import { DeviceAuthorizationView } from './DeviceAuthorizationView'
import { COMMON_REGIONS, REGION_PATTERN, SESSION_NAME_PATTERN, normaliseStartUrl, sessionFileName } from './model'
import { reportBackgroundSync } from './reportBackgroundSync'

interface AddSessionDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Sessions Bridge already has, to refuse a name that would overwrite one. */
    sessions: BridgeSession[]
    /** False while the list of sessions is missing (loading, or it failed), so a clash cannot be ruled out. */
    sessionsKnown: boolean
}

/** Adds an AWS SSO session: its details, then the AWS device sign-in, then the account list. */
export function AddSessionDialog({ open, onOpenChange, sessions, sessionsKnown }: AddSessionDialogProps) {
    const auth = useDeviceAuthorization({ onBackgroundResult: reportBackgroundSync })

    const close = () => {
        // Now, not when the content unmounts: an approval that arrives while the dialog fades out
        // would still add the session. An account sync that has already started carries on and
        // reports with a toast.
        auth.stop()
        onOpenChange(false)
    }

    return (
        <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
            <DialogContent className="max-w-md">
                {/* Mounted with the dialog, so the form is fresh on every open. */}
                <AddSessionFlow auth={auth} sessions={sessions} sessionsKnown={sessionsKnown} onClose={close} />
            </DialogContent>
        </Dialog>
    )
}

function nameError(name: string, sessions: BridgeSession[]): string | null {
    if (name === '') return 'Enter a name for the session.'
    if (!SESSION_NAME_PATTERN.test(name)) return 'Use letters, digits, spaces, dashes and underscores, starting with a letter or digit, at most 63 characters.'
    const existing = sessions.find((session) => sessionFileName(session.name) === sessionFileName(name))
    if (existing) return `Bridge would store this under the same name as the session "${existing.name}" and replace it. Choose another name.`
    return null
}

interface AddSessionFlowProps {
    auth: ReturnType<typeof useDeviceAuthorization>
    sessions: BridgeSession[]
    sessionsKnown: boolean
    onClose: () => void
}

function AddSessionFlow({ auth, sessions, sessionsKnown, onClose }: AddSessionFlowProps) {
    const nameId = useId()
    const urlId = useId()
    const regionId = useId()
    const [name, setName] = useState('')
    const [startUrl, setStartUrl] = useState('')
    // Organisations usually have one Identity Center region, so the region of an existing session is the best guess.
    const [region, setRegion] = useState(() => sessions[0]?.region ?? 'us-east-1')
    const [submitted, setSubmitted] = useState(false)
    const [target, setTarget] = useState<DeviceAuthorizationTarget | null>(null)

    const trimmedName = name.trim()
    const trimmedRegion = region.trim().toLowerCase()
    const normalisedUrl = normaliseStartUrl(startUrl)
    const errors = {
        name: nameError(trimmedName, sessions),
        startUrl: startUrl.trim() === '' ? 'Enter the start URL of your AWS access portal.' : normalisedUrl === null ? 'Enter a full https address, such as https://my-company.awsapps.com/start.' : null,
        region: trimmedRegion === '' ? 'Enter the region of your IAM Identity Center.' : REGION_PATTERN.test(trimmedRegion) ? null : 'Enter an AWS region code, such as us-east-1.',
    }
    const sharesSignIn = normalisedUrl !== null ? sessions.find((session) => session.startUrl === normalisedUrl) : undefined

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        setSubmitted(true)
        const firstInvalid = errors.name ? nameId : errors.startUrl || normalisedUrl === null ? urlId : errors.region ? regionId : null
        if (firstInvalid !== null || normalisedUrl === null) {
            // Focus moves to the field to correct; a screen reader then reads its message with it.
            if (firstInvalid !== null) document.getElementById(firstInvalid)?.focus()
            return
        }
        const next: DeviceAuthorizationTarget = { sessionName: trimmedName, startUrl: normalisedUrl, region: trimmedRegion, isNew: true }
        setTarget(next)
        void auth.start(next)
    }

    if (auth.state.status !== 'idle' && target) {
        return (
            <DeviceAuthorizationView
                state={auth.state}
                sessionName={target.sessionName}
                onCancel={onClose}
                onClose={onClose}
                onRestart={() => void auth.start(target)}
                onRetrySync={auth.retrySync}
                onEdit={auth.cancel}
            />
        )
    }

    const show = (error: string | null) => (submitted ? error : null)

    return (
        <form onSubmit={handleSubmit} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" noValidate>
            <DialogHeader>
                <DialogTitle>Add an AWS SSO session</DialogTitle>
                <DialogDescription>
                    Bridge signs in to IAM Identity Center with a one-time code that you approve in your browser, then lists the accounts and roles you can use.
                </DialogDescription>
            </DialogHeader>

            <Field id={nameId} label="Session name" error={show(errors.name)} hint={sessionsKnown
                ? 'How Bridge refers to this sign-in. It is not sent to AWS.'
                : "The existing sessions haven't loaded. If one has this name already, it is replaced."}>
                <Input
                    id={nameId}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="my-company"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={63}
                    aria-invalid={show(errors.name) !== null}
                    aria-describedby={`${nameId}-hint`}
                    autoFocus
                />
            </Field>

            <Field
                id={urlId}
                label="Start URL"
                error={show(errors.startUrl)}
                hint={sharesSignIn
                    ? `The session "${sharesSignIn.name}" uses this start URL too. The two share one AWS sign-in.`
                    : 'The address of your AWS access portal.'}
            >
                <Input
                    id={urlId}
                    type="url"
                    inputMode="url"
                    value={startUrl}
                    onChange={(event) => setStartUrl(event.target.value)}
                    placeholder="https://my-company.awsapps.com/start"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono"
                    aria-invalid={show(errors.startUrl) !== null}
                    aria-describedby={`${urlId}-hint`}
                />
            </Field>

            <Field id={regionId} label="Identity Center region" error={show(errors.region)} hint="Where IAM Identity Center is set up. Your clusters can be in other regions.">
                <Input
                    id={regionId}
                    value={region}
                    onChange={(event) => setRegion(event.target.value)}
                    placeholder="us-east-1"
                    list={`${regionId}-regions`}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="font-mono"
                    aria-invalid={show(errors.region) !== null}
                    aria-describedby={`${regionId}-hint`}
                />
                <datalist id={`${regionId}-regions`}>
                    {COMMON_REGIONS.map((code) => <option key={code} value={code} />)}
                </datalist>
            </Field>

            <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
                <Button type="submit">Continue to sign-in</Button>
            </DialogFooter>
        </form>
    )
}

function Field({ id, label, error, hint, children }: { id: string; label: string; error: string | null; hint: string; children: React.ReactNode }) {
    return (
        <div className="grid gap-1.5">
            <Label htmlFor={id}>{label}</Label>
            {children}
            <p id={`${id}-hint`} className={error ? 'text-xs text-status-danger' : 'text-xs text-muted-foreground'}>{error ?? hint}</p>
        </div>
    )
}
