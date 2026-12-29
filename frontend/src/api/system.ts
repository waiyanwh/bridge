import { request } from './client'

export interface SystemInfo {
    version: string
    buildTime: string
    /** True when Bridge runs inside its desktop shell rather than a browser tab. */
    desktop: boolean
    platform: string
    arch: string
}

export function fetchSystemInfo(signal?: AbortSignal): Promise<SystemInfo> {
    return request('/system/info', { signal, skipContext: true, fallback: "Couldn't load Bridge version information." })
}

/** Desktop shell only: opens an http(s) URL in the user's default browser. */
export function openExternalViaShell(url: string): Promise<{ success: boolean }> {
    return request('/system/open-external', { method: 'POST', body: { url }, skipContext: true, fallback: "Couldn't open the link." })
}

/** Desktop shell only: tells the window which theme the page shows, so its title bar matches. */
export function setShellAppearance(theme: 'dark' | 'light', followsSystem: boolean): Promise<{ success: boolean }> {
    return request('/system/appearance', { method: 'POST', body: { theme, followsSystem }, skipContext: true })
}

/** Desktop shell only: shows a native save dialog and writes the file. */
export function saveFileViaShell(filename: string, content: string): Promise<{ saved: boolean; path?: string }> {
    return request('/system/save-file', { method: 'POST', body: { filename, content }, skipContext: true, fallback: "Couldn't save the file." })
}
