import { useId, useState, type FormEvent } from 'react'
import { ContextTarget } from '@/components/aws/ContextTarget'
import { SegmentedControl, type SegmentedOption } from '@/components/settings/SegmentedControl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useUnlockContext } from '@/hooks/useProtection'
import { describeContext, formatCount } from '@/lib/format'
import { confirmsContext, DEFAULT_UNLOCK_MINUTES, UNLOCK_MINUTES } from './model'

const MINUTE_NOUN = { one: 'minute', other: 'minutes' }

const DURATIONS: ReadonlyArray<SegmentedOption<string>> = UNLOCK_MINUTES.map((minutes) => ({
    value: String(minutes),
    label: String(minutes),
}))

export interface UnlockTarget {
    contextName: string
    clusterName?: string
}

interface UnlockDialogProps {
    target: UnlockTarget
    open: boolean
    onOpenChange: (open: boolean) => void
}

/** Allows changes to one protected context for a while. It never runs the action that led here. */
export function UnlockDialog({ target, open, onOpenChange }: UnlockDialogProps) {
    const unlock = useUnlockContext()

    const handleOpenChange = (next: boolean) => {
        // Stay open while the request runs, so its outcome is always seen.
        if (!next && unlock.isPending) return
        if (!next) unlock.reset()
        onOpenChange(next)
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-w-md" hideClose>
                {/* Mounted with the dialog, so nothing typed for one context is left for the next. */}
                <UnlockForm target={target} unlock={unlock} onDone={() => handleOpenChange(false)} />
            </DialogContent>
        </Dialog>
    )
}

interface UnlockFormProps {
    target: UnlockTarget
    unlock: ReturnType<typeof useUnlockContext>
    onDone: () => void
}

function UnlockForm({ target: { contextName, clusterName }, unlock, onDone }: UnlockFormProps) {
    const inputId = useId()
    const durationId = useId()
    const [typed, setTyped] = useState('')
    const [minutes, setMinutes] = useState(String(DEFAULT_UNLOCK_MINUTES))
    const { title } = describeContext(contextName, clusterName)
    const confirmed = confirmsContext(typed, contextName, title)
    const duration = formatCount(Number(minutes), MINUTE_NOUN)

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        if (!confirmed || unlock.isPending) return
        unlock.mutate(
            { contextName, minutes: Number(minutes) },
            {
                onSuccess: () => {
                    toast.success(`Unlocked for ${duration}`, { description: `You can now make changes in ${title}. Nothing has been changed yet.` })
                    onDone()
                },
            },
        )
    }

    return (
        <form onSubmit={handleSubmit} className="grid min-w-0 gap-4" noValidate>
            <DialogHeader className="pr-0">
                <DialogTitle>Unlock {title}?</DialogTitle>
                <DialogDescription>
                    This cluster is protected. Unlocking allows changes to it for a limited time, from every Bridge window.
                </DialogDescription>
            </DialogHeader>

            <ContextTarget contextName={contextName} clusterName={clusterName} />

            <div className="grid gap-1.5">
                <Label htmlFor={inputId} className="leading-5 [overflow-wrap:anywhere]">
                    Type <span className="font-mono">{title}</span> to confirm
                </Label>
                <Input
                    id={inputId}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    className="font-mono"
                    autoComplete="off"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                />
            </div>

            <div className="grid justify-items-start gap-1.5">
                <span id={durationId} className="text-sm font-medium">Minutes until it is protected again</span>
                <SegmentedControl value={minutes} onChange={setMinutes} options={DURATIONS} labelledBy={durationId} />
            </div>

            <p className="text-xs leading-5 text-muted-foreground">
                While it is unlocked, Bridge also removes expired access grants. A shell that is still open when the time
                runs out stays open until you close it.
            </p>

            {unlock.isError ? <InlineAlert>{unlock.error.message}</InlineAlert> : null}

            <DialogFooter>
                <Button variant="outline" onClick={onDone} disabled={unlock.isPending}>Cancel</Button>
                <Button type="submit" disabled={!confirmed} loading={unlock.isPending}>Unlock for {duration}</Button>
            </DialogFooter>
        </form>
    )
}
