import { useId, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useCreateTunnel } from '@/hooks'
import { openExternal } from '@/lib/shell'

interface ForwardPortDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    namespace: string
    resourceType: 'pod' | 'service'
    resourceName: string
    /** Ports the resource declares. Without them the port is typed in. */
    availablePorts?: number[]
}

const NO_PORTS: number[] = []

function parsePort(value: string): number | null {
    if (!/^\d+$/.test(value.trim())) return null
    const port = Number(value)
    return port >= 1 && port <= 65535 ? port : null
}

/** Starts a port forward from this machine to a pod or service. */
export function ForwardPortDialog({ open, onOpenChange, ...target }: ForwardPortDialogProps) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                {/* Mounted with the dialog, so the form is fresh every time it opens. */}
                <ForwardPortForm {...target} onDone={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    )
}

function ForwardPortForm({
    namespace,
    resourceType,
    resourceName,
    availablePorts = NO_PORTS,
    onDone,
}: Omit<ForwardPortDialogProps, 'open' | 'onOpenChange'> & { onDone: () => void }) {
    const targetId = useId()
    const localId = useId()
    const [targetPort, setTargetPort] = useState(availablePorts[0]?.toString() ?? '')
    const [localPort, setLocalPort] = useState('')
    const createTunnel = useCreateTunnel()

    const target = parsePort(targetPort)
    const local = localPort.trim() === '' ? undefined : parsePort(localPort)
    const localInvalid = local === null
    const canSubmit = target !== null && !localInvalid

    const handleSubmit = (event: FormEvent) => {
        event.preventDefault()
        if (target === null || localInvalid) return
        createTunnel.mutate(
            { namespace, resourceType, resourceName, targetPort: target, localPort: local ?? undefined },
            {
                onSuccess: (tunnel) => {
                    toast.success('Port forward started', {
                        description: `localhost:${tunnel.localPort} now reaches ${resourceName}:${tunnel.targetPort}.`,
                        action: {
                            label: 'Open',
                            onClick: () => { void openExternal(tunnel.url).catch(() => undefined) },
                        },
                    })
                    onDone()
                },
            },
        )
    }

    return (
        <form onSubmit={handleSubmit} className="grid gap-4" noValidate>
            <DialogHeader>
                <DialogTitle>Forward a port</DialogTitle>
                <DialogDescription>
                    Reach {resourceType} <span className="font-mono text-foreground">{resourceName}</span> on localhost.
                    The forward runs until you stop it or Bridge exits.
                </DialogDescription>
            </DialogHeader>

            <div className="grid gap-1.5">
                <Label htmlFor={targetId}>Port on the {resourceType}</Label>
                {availablePorts.length > 0 ? (
                    <Select value={targetPort} onValueChange={setTargetPort}>
                        <SelectTrigger id={targetId} className="font-mono">
                            <SelectValue placeholder="Choose a port" />
                        </SelectTrigger>
                        <SelectContent>
                            {availablePorts.map((port) => (
                                <SelectItem key={port} value={port.toString()} className="font-mono">{port}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                ) : (
                    <Input
                        id={targetId}
                        inputMode="numeric"
                        value={targetPort}
                        onChange={(event) => setTargetPort(event.target.value)}
                        placeholder="8080"
                        className="font-mono"
                        autoComplete="off"
                        aria-invalid={targetPort !== '' && target === null}
                        autoFocus
                    />
                )}
                {targetPort !== '' && target === null ? (
                    <p className="text-xs text-status-danger">Enter a port between 1 and 65535.</p>
                ) : null}
            </div>

            <div className="grid gap-1.5">
                <Label htmlFor={localId}>Port on this computer</Label>
                <Input
                    id={localId}
                    inputMode="numeric"
                    value={localPort}
                    onChange={(event) => setLocalPort(event.target.value)}
                    placeholder="Automatic"
                    className="font-mono"
                    autoComplete="off"
                    aria-invalid={localInvalid}
                    aria-describedby={`${localId}-hint`}
                />
                <p id={`${localId}-hint`} className={localInvalid ? 'text-xs text-status-danger' : 'text-xs text-muted-foreground'}>
                    {localInvalid ? 'Enter a port between 1 and 65535, or leave it empty.' : 'Leave empty and Bridge picks a free port.'}
                </p>
            </div>

            {createTunnel.isError ? <InlineAlert>{createTunnel.error.message}</InlineAlert> : null}

            <DialogFooter>
                <Button type="button" variant="outline" onClick={onDone} disabled={createTunnel.isPending}>Cancel</Button>
                <Button type="submit" disabled={!canSubmit} loading={createTunnel.isPending}>Start forwarding</Button>
            </DialogFooter>
        </form>
    )
}
