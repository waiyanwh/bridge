/**
 * Copies text to the clipboard. Falls back to a hidden textarea where the async Clipboard API
 * is unavailable (some embedded webviews, or pages not served from a secure origin).
 * Resolves to whether the copy succeeded.
 */
export async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text)
            return true
        }
    } catch {
        // Permission denied or unsupported: try the legacy path.
    }

    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    try {
        return document.execCommand('copy')
    } catch {
        return false
    } finally {
        area.remove()
    }
}
