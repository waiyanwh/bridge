import { openExternalViaShell, saveFileViaShell, type SystemInfo } from '@/api'
import { queryClient } from '@/lib/queryClient'

/** True when Bridge runs in its desktop window, where the webview cannot open tabs or download files itself. */
export function isDesktopShell(): boolean {
    return queryClient.getQueryData<SystemInfo>(['system', 'info'])?.desktop === true
}

/** Opens an http(s) link in the user's browser. */
export async function openExternal(url: string): Promise<void> {
    if (isDesktopShell()) {
        await openExternalViaShell(url)
        return
    }
    window.open(url, '_blank', 'noopener,noreferrer')
}

/**
 * Saves text as a file: a native save dialog in the desktop app, a download in the browser.
 * Resolves to false when the user cancelled the dialog.
 */
export async function saveTextFile(filename: string, content: string, mimeType = 'text/plain'): Promise<boolean> {
    if (isDesktopShell()) {
        const result = await saveFileViaShell(filename, content)
        return result.saved
    }
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    return true
}
