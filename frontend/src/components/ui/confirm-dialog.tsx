import * as React from 'react'
import { Button } from '@/components/ui/button'
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog'

interface ConfirmDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The action as a question or statement: "Restart api-gateway?" */
    title: string
    /** What will happen, including anything that cannot be undone. */
    description: React.ReactNode
    /** The verb on the confirm button: "Restart", "Revoke access". */
    confirmLabel: string
    cancelLabel?: string
    /** `danger` for actions that interrupt workloads or remove access. */
    tone?: 'default' | 'danger'
    onConfirm: () => void
    /** Keeps the dialog open and shows progress while the action runs. */
    isPending?: boolean
    children?: React.ReactNode
}

/** Confirmation for actions that change the cluster. Cancel is the default focus. */
export function ConfirmDialog({
    open,
    onOpenChange,
    title,
    description,
    confirmLabel,
    cancelLabel = 'Cancel',
    tone = 'default',
    onConfirm,
    isPending = false,
    children,
}: ConfirmDialogProps) {
    return (
        <Dialog open={open} onOpenChange={(next) => (isPending ? undefined : onOpenChange(next))}>
            <DialogContent className="max-w-md" hideClose>
                <DialogHeader className="pr-0">
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription asChild>
                        <div>{description}</div>
                    </DialogDescription>
                </DialogHeader>
                {children}
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending} autoFocus>
                        {cancelLabel}
                    </Button>
                    <Button
                        variant={tone === 'danger' ? 'destructive' : 'default'}
                        onClick={onConfirm}
                        loading={isPending}
                    >
                        {confirmLabel}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
