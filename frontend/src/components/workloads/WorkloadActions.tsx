import { useId, useRef, useState, type FormEvent, type RefObject } from 'react'
import { Diff, Minus, Plus, RotateCw } from 'lucide-react'
import type { RestartableWorkload, ScalableWorkload } from '@/api'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { ClusterTarget } from '@/components/resource/ClusterTarget'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useRestartWorkload, useScaleWorkload } from '@/hooks'

const KIND_LABEL: Record<RestartableWorkload, string> = {
    deployment: 'deployment',
    statefulset: 'stateful set',
    daemonset: 'daemon set',
}

const RESTART_EFFECT: Record<RestartableWorkload, string> = {
    deployment: 'Its pods are replaced gradually, following the rollout strategy. Connections to the old pods are closed.',
    statefulset: 'Its pods are replaced one at a time, in order. Each pod is unavailable while it restarts.',
    daemonset: 'The pod on every node is replaced, a few nodes at a time.',
}

const MAX_REPLICAS = 1000

interface WorkloadActionsProps {
    kind: RestartableWorkload
    namespace: string
    name: string
    /** Desired replica count. Pass it for kinds that can be scaled; without it Scale is not offered. */
    replicas?: number
    /** Disables the actions, e.g. when the workload no longer exists. */
    disabled?: boolean
}

/** Scale and Restart, the two changes Bridge can make to a running workload. */
export function WorkloadActions({ kind, namespace, name, replicas, disabled = false }: WorkloadActionsProps) {
    const canScale = replicas !== undefined && kind !== 'daemonset'
    return (
        <>
            {canScale ? (
                <ScaleAction kind={kind as ScalableWorkload} namespace={namespace} name={name} replicas={replicas} disabled={disabled} />
            ) : null}
            <RestartAction kind={kind} namespace={namespace} name={name} disabled={disabled} />
        </>
    )
}

function RestartAction({ kind, namespace, name, disabled }: Omit<WorkloadActionsProps, 'replicas'>) {
    const [open, setOpen] = useState(false)
    const restart = useRestartWorkload()

    const handleOpenChange = (next: boolean) => {
        if (!next) restart.reset()
        setOpen(next)
    }

    const confirm = () => {
        restart.mutate(
            { kind, namespace, name },
            {
                onSuccess: () => {
                    toast.success('Restart started', { description: `${name} is replacing its pods.` })
                    handleOpenChange(false)
                },
            },
        )
    }

    return (
        <>
            <GuardedButton icon={RotateCw} variant="outline" size="sm" onClick={() => setOpen(true)} disabled={disabled}>
                Restart
            </GuardedButton>
            <ConfirmDialog
                open={open}
                onOpenChange={handleOpenChange}
                title={`Restart ${name}?`}
                description={RESTART_EFFECT[kind]}
                confirmLabel={`Restart ${KIND_LABEL[kind]}`}
                onConfirm={confirm}
                isPending={restart.isPending}
                changesCluster
            >
                <ClusterTarget namespace={namespace} />
                {restart.isError ? <InlineAlert>{restart.error.message}</InlineAlert> : null}
            </ConfirmDialog>
        </>
    )
}

interface ScaleActionProps {
    kind: ScalableWorkload
    namespace: string
    name: string
    replicas: number
    disabled?: boolean
}

function ScaleAction({ kind, namespace, name, replicas, disabled }: ScaleActionProps) {
    const [open, setOpen] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const scale = useScaleWorkload()

    const handleOpenChange = (next: boolean) => {
        // Stay open while the request runs, so its outcome is always seen.
        if (!next && scale.isPending) return
        if (!next) scale.reset()
        setOpen(next)
    }

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <PopoverTrigger asChild>
                <GuardedButton icon={Diff} variant="outline" size="sm" disabled={disabled}>
                    Scale
                </GuardedButton>
            </PopoverTrigger>
            <PopoverContent
                className="w-72"
                onOpenAutoFocus={(event) => {
                    // Not `autoFocus`: the sheet behind takes that focus back, and it ends up on the minus button.
                    event.preventDefault()
                    inputRef.current?.focus()
                }}
            >
                {/* Mounted with the popover, so it always starts from the current replica count. */}
                <ScaleForm
                    kind={kind}
                    namespace={namespace}
                    name={name}
                    replicas={replicas}
                    scale={scale}
                    inputRef={inputRef}
                    onDone={() => handleOpenChange(false)}
                />
            </PopoverContent>
        </Popover>
    )
}

function ScaleForm({
    kind,
    namespace,
    name,
    replicas,
    scale,
    inputRef,
    onDone,
}: ScaleActionProps & {
    scale: ReturnType<typeof useScaleWorkload>
    inputRef: RefObject<HTMLInputElement>
    onDone: () => void
}) {
    const inputId = useId()
    const [text, setText] = useState(String(replicas))
    const parsed = /^\d+$/.test(text.trim()) ? Number(text) : null
    const valid = parsed !== null && parsed <= MAX_REPLICAS
    const changed = valid && parsed !== replicas

    const step = (delta: number) => {
        const base = parsed ?? replicas
        setText(String(Math.min(MAX_REPLICAS, Math.max(0, base + delta))))
    }

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        if (!changed || parsed === null) return
        scale.mutate(
            { kind, namespace, name, replicas: parsed },
            {
                onSuccess: () => {
                    toast.success(`Scaling to ${parsed} ${parsed === 1 ? 'replica' : 'replicas'}`, { description: name })
                    scale.reset()
                    onDone()
                },
            },
        )
    }

    return (
        <form onSubmit={handleSubmit} className="grid gap-3" noValidate>
            <div className="grid gap-1.5">
                <Label htmlFor={inputId}>Replicas</Label>
                <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="icon" onClick={() => step(-1)} disabled={(parsed ?? replicas) <= 0} aria-label="One fewer replica">
                        <Minus className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Input
                        id={inputId}
                        ref={inputRef}
                        inputMode="numeric"
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        // Typing replaces the count. With the caret after it, "5" would turn 3 replicas into 35.
                        onFocus={(event) => event.target.select()}
                        className="text-center font-mono tabular-nums"
                        autoComplete="off"
                        aria-invalid={!valid}
                    />
                    <Button type="button" variant="outline" size="icon" onClick={() => step(1)} disabled={(parsed ?? replicas) >= MAX_REPLICAS} aria-label="One more replica">
                        <Plus className="h-4 w-4" aria-hidden="true" />
                    </Button>
                </div>
                {/* One line that is always present, so the popover never changes height while typing. */}
                <p className={valid && parsed !== 0 ? 'text-xs text-muted-foreground' : 'text-xs text-status-warning'}>
                    {!valid
                        ? `Enter a whole number from 0 to ${MAX_REPLICAS}.`
                        : parsed === 0
                            ? 'Zero replicas stops every pod.'
                            : `Currently ${replicas}.`}
                </p>
            </div>
            {scale.isError ? <InlineAlert>{scale.error.message}</InlineAlert> : null}
            <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" size="sm" onClick={onDone} disabled={scale.isPending}>Cancel</Button>
                <GuardedButton type="submit" size="sm" disabled={!changed} loading={scale.isPending}>
                    Scale
                </GuardedButton>
            </div>
        </form>
    )
}
