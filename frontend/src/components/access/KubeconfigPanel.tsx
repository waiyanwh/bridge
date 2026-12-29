import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Download, Eye, EyeOff } from 'lucide-react'
import { errorMessage } from '@/api'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { InlineAlert } from '@/components/ui/state'
import { saveTextFile } from '@/lib/shell'
import { kubeconfigFilename, maskKubeconfig } from './grants'

interface KubeconfigPanelProps {
    /** The kubeconfig, token included. It comes from the state of the dialog that renders this panel and goes nowhere else. */
    kubeconfig: string
    /** Name of the grant, for the suggested file name. */
    grantName: string
}

/**
 * Shows a kubeconfig with its token hidden until asked, and offers to copy or save it. The text
 * is only ever handed to the clipboard and to the save dialog, both on a click: it is not logged,
 * not put in a toast and not stored.
 */
export function KubeconfigPanel({ kubeconfig, grantName }: KubeconfigPanelProps) {
    const [revealed, setRevealed] = useState(false)
    const [saving, setSaving] = useState(false)
    const [saveResult, setSaveResult] = useState<{ ok: boolean; text: string } | null>(null)
    const masked = useMemo(() => maskKubeconfig(kubeconfig), [kubeconfig])
    const filename = kubeconfigFilename(grantName)
    const contents = useRef<HTMLPreElement>(null)

    // The user entry, with the token, is the last part of the file and starts out of view.
    useLayoutEffect(() => {
        if (revealed && contents.current) contents.current.scrollTop = contents.current.scrollHeight
    }, [revealed])

    const save = async () => {
        setSaving(true)
        setSaveResult(null)
        try {
            const saved = await saveTextFile(filename, kubeconfig, 'application/yaml')
            if (saved) setSaveResult({ ok: true, text: 'File saved. Delete it once it has been handed over.' })
        } catch (error) {
            setSaveResult({ ok: false, text: errorMessage(error, "Couldn't save the file.") })
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    variant="outline"
                    size="sm"
                    className="min-w-[7.75rem]"
                    onClick={() => setRevealed((value) => !value)}
                >
                    {revealed
                        ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                        : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                    {revealed ? 'Hide token' : 'Show token'}
                </Button>
                <CopyButton value={kubeconfig} variant="outline">Copy</CopyButton>
                <Button variant="outline" size="sm" onClick={() => { void save() }} loading={saving}>
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Save as file
                </Button>
            </div>

            {/* A fixed height: showing the token must not move the buttons around it. */}
            <pre
                ref={contents}
                tabIndex={0}
                aria-label={revealed ? 'Kubeconfig, token visible' : 'Kubeconfig, token hidden'}
                className="h-56 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-3 font-mono text-xs leading-5 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                {revealed
                    ? kubeconfig
                    : masked ?? 'The contents are hidden. Copy or save still give the complete kubeconfig.'}
            </pre>

            {/* One line that is always there, so a saved file is confirmed without anything moving. */}
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]" role="status">
                {saveResult?.ok
                    ? saveResult.text
                    : revealed
                        ? 'The token is visible. Anyone who can see this screen can copy it.'
                        : 'The token is hidden here. Copy and Save as file include it.'}
            </p>

            {saveResult && !saveResult.ok ? <InlineAlert>{saveResult.text}</InlineAlert> : null}
        </div>
    )
}
