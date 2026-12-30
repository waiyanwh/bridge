import { useEffect, useRef, useState } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import { isApiError } from '@/api'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { ClusterTarget } from '@/components/resource/ClusterTarget'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Kbd, MOD_KEY } from '@/components/ui/kbd'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useProtectionGate } from '@/context/ProtectionContext'
import { useTheme } from '@/context/ThemeContext'
import { useApplyResourceYaml, useResourceYaml } from '@/hooks'
import { defineEditorThemes, EDITOR_THEMES, monaco } from '@/lib/monaco'

interface YamlEditorDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Kind as the YAML API expects it, e.g. `deployments`. */
    resourceType: string
    namespace: string
    name: string
    group?: string
    version?: string
    onSuccess?: () => void
}

/** Panels Monaco opens over the text (find, suggestions, its command list) and closes on Escape itself. */
const EDITOR_PANELS = '.find-widget.visible, .suggest-widget.visible, .parameter-hints-widget.visible, .quick-input-widget:not([style*="display: none"])'

/** Edits a resource's manifest and applies it to the cluster, after an explicit confirmation. */
export function YamlEditorDialog({ open, onOpenChange, onSuccess, ...target }: YamlEditorDialogProps) {
    const [dirty, setDirty] = useState(false)
    const [confirmDiscard, setConfirmDiscard] = useState(false)

    const close = () => {
        setDirty(false)
        setConfirmDiscard(false)
        onOpenChange(false)
    }

    const handleOpenChange = (next: boolean) => {
        if (next) return onOpenChange(true)
        // Escape, the backdrop and Cancel all land here; none of them should silently drop edits.
        if (dirty) setConfirmDiscard(true)
        else close()
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent
                hideClose
                onEscapeKeyDown={(event) => {
                    // Escape closes the top layer only: a panel open inside the editor goes before the dialog.
                    const editor = event.target instanceof Element ? event.target.closest('.monaco-editor') : null
                    if (editor?.querySelector(EDITOR_PANELS)) event.preventDefault()
                }}
                className="flex h-[calc(100dvh-2rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0"
            >
                <EditorBody
                    {...target}
                    onDirtyChange={setDirty}
                    onCancel={() => handleOpenChange(false)}
                    onApplied={() => {
                        onSuccess?.()
                        close()
                    }}
                />
            </DialogContent>
            <ConfirmDialog
                open={confirmDiscard}
                onOpenChange={setConfirmDiscard}
                title="Discard your changes?"
                description="Your edits to this manifest have not been applied to the cluster."
                confirmLabel="Discard changes"
                cancelLabel="Keep editing"
                tone="danger"
                onConfirm={close}
            />
        </Dialog>
    )
}

/** Errors that only the current manifest can resolve: it changed since it was opened, or its version line is gone. */
const RELOAD_CODES = ['CONFLICT', 'RESOURCE_VERSION_REQUIRED']

interface EditorBodyProps extends Omit<YamlEditorDialogProps, 'open' | 'onOpenChange' | 'onSuccess'> {
    onDirtyChange: (dirty: boolean) => void
    onCancel: () => void
    onApplied: () => void
}

/** Mounted only while the dialog is open, so every opening starts from the live manifest. */
function EditorBody({ resourceType, namespace, name, group, version, onDirtyChange, onCancel, onApplied }: EditorBodyProps) {
    const { resolvedTheme } = useTheme()
    const query = useResourceYaml({ resourceType, namespace, name, group, version }, true)
    const apply = useApplyResourceYaml()
    const { locked, requestUnlock } = useProtectionGate()
    const [draft, setDraft] = useState<string | null>(null)
    const [confirmApply, setConfirmApply] = useState(false)
    const [confirmReload, setConfirmReload] = useState(false)

    const original = query.data?.yaml ?? ''
    const value = draft ?? original
    const hasChanges = draft !== null && draft !== original

    useEffect(() => {
        onDirtyChange(hasChanges)
    }, [hasChanges, onDirtyChange])

    // The editor's save shortcut is registered once; it reads the latest state through this ref.
    const requestApply = useRef(() => {})
    useEffect(() => {
        requestApply.current = () => {
            if (!hasChanges || apply.isPending) return
            if (locked) requestUnlock()
            else setConfirmApply(true)
        }
    })

    const handleMount: OnMount = (editor) => {
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => requestApply.current())
        editor.focus()
    }

    const submit = () => {
        apply.mutate(
            { resourceType, namespace, name, group, version, yaml: value },
            {
                onSuccess: () => {
                    toast.success('Changes applied', { description: `${name} was updated.` })
                    onApplied()
                },
                // The message is shown beside the editor, where the fix is made.
                onError: () => setConfirmApply(false),
            },
        )
    }

    const canReload = isApiError(apply.error) && RELOAD_CODES.includes(apply.error.code ?? '')

    const reload = async () => {
        const result = await query.refetch()
        // The edits are dropped only once there is something to replace them with.
        if (result.isError) return
        setDraft(null)
        apply.reset()
        setConfirmReload(false)
    }

    return (
        <>
            <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3">
                <div className="min-w-0">
                    <DialogTitle className="text-base">Edit YAML</DialogTitle>
                    <DialogDescription className="truncate font-mono text-xs" title={`${resourceType}/${name}`}>
                        {namespace ? `${namespace} / ` : ''}{name}
                    </DialogDescription>
                </div>
                {hasChanges ? <Badge variant="warning" className="shrink-0">Unsaved changes</Badge> : null}
            </div>

            <div className="relative min-h-0 flex-1">
                {query.isPending ? (
                    <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading manifest">
                        {[40, 28, 52, 36, 60, 44, 32, 48].map((width, index) => (
                            <Skeleton key={index} className="h-4" style={{ width: `${width}%` }} />
                        ))}
                    </div>
                ) : query.isLoadingError ? (
                    <ErrorState
                        title="Couldn't load the YAML"
                        error={query.error}
                        onRetry={() => { void query.refetch() }}
                        isRetrying={query.isFetching}
                    />
                ) : (
                    <Editor
                        height="100%"
                        language="yaml"
                        beforeMount={defineEditorThemes}
                        theme={EDITOR_THEMES[resolvedTheme]}
                        value={value}
                        onChange={(next) => setDraft(next ?? '')}
                        onMount={handleMount}
                        loading={<Skeleton className="h-full w-full rounded-none" />}
                        options={{
                            readOnly: apply.isPending,
                            minimap: { enabled: false },
                            fontSize: 13,
                            fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
                            lineNumbers: 'on',
                            scrollBeyondLastLine: false,
                            automaticLayout: true,
                            tabSize: 2,
                            wordWrap: 'on',
                            renderWhitespace: 'boundary',
                            stickyScroll: { enabled: false },
                            padding: { top: 12, bottom: 12 },
                        }}
                    />
                )}
            </div>

            {apply.isError ? (
                <InlineAlert
                    // On a phone the button goes under the text, which then has the full width. A very long message scrolls.
                    className="max-h-[40dvh] shrink-0 overflow-y-auto rounded-none border-x-0 border-b-0 max-sm:flex-wrap max-sm:[&>div:first-of-type]:basis-[calc(100%-1.5rem)] max-sm:[&>div:nth-of-type(2)]:ml-6"
                    action={canReload ? (
                        <Button variant="outline" size="sm" onClick={() => setConfirmReload(true)} disabled={apply.isPending}>
                            Reload latest
                        </Button>
                    ) : undefined}
                >
                    {apply.error.message}
                </InlineAlert>
            ) : null}

            <div className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3">
                <p className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:flex">
                    <span className="inline-flex gap-0.5"><Kbd>{MOD_KEY}</Kbd><Kbd>S</Kbd></span>
                    to apply
                </p>
                <div className="ml-auto flex items-center gap-2">
                    <Button variant="outline" onClick={onCancel} disabled={apply.isPending}>Cancel</Button>
                    <GuardedButton onClick={() => setConfirmApply(true)} disabled={!hasChanges || apply.isPending}>
                        Apply…
                    </GuardedButton>
                </div>
            </div>

            <ConfirmDialog
                open={confirmApply}
                onOpenChange={setConfirmApply}
                title={`Apply changes to ${name}?`}
                description="The live resource is replaced with this manifest right away. Kubernetes may restart pods to match it."
                confirmLabel="Apply to cluster"
                onConfirm={submit}
                isPending={apply.isPending}
                changesCluster
            >
                <ClusterTarget namespace={namespace} />
            </ConfirmDialog>

            <ConfirmDialog
                open={confirmReload}
                onOpenChange={setConfirmReload}
                title={`Reload ${name}?`}
                description="The editor is replaced with the latest manifest from the cluster and your edits are lost. Copy anything you want to keep first."
                confirmLabel="Discard edits and reload"
                cancelLabel="Keep editing"
                tone="danger"
                onConfirm={() => { void reload() }}
                isPending={query.isFetching}
            >
                {query.isRefetchError ? (
                    <InlineAlert>Couldn't load the latest manifest: {query.error.message}</InlineAlert>
                ) : null}
            </ConfirmDialog>
        </>
    )
}
