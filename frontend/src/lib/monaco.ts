/*
 * Monaco, bundled with the app. The React wrapper's default is to download the editor from a
 * public CDN at run time, which fails offline and would run third-party code in a page that can
 * reveal secrets and open shells. Bridge ships the editor itself instead: the core plus YAML
 * highlighting only, loaded the first time someone opens the YAML editor.
 */
import { loader } from '@monaco-editor/react'
// The editor core and its features, without the ~80 bundled languages and their language services.
import 'monaco-editor/esm/vs/editor/edcore.main.js'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker'
import { tokenToHex } from '@/lib/theme'

self.MonacoEnvironment = {
    getWorker: () => new EditorWorker(),
}

loader.config({ monaco })

export const EDITOR_THEMES = { dark: 'bridge-dark', light: 'bridge-light' } as const

const FALLBACK_COLORS = {
    dark: { background: '#0d1017', muted: '#232733', mutedForeground: '#9aa1b0' },
    light: { background: '#f9fafb', muted: '#eef0f4', mutedForeground: '#626975' },
} as const

function defineEditorTheme(theme: keyof typeof EDITOR_THEMES) {
    const fallback = FALLBACK_COLORS[theme]
    // Design tokens resolve for the theme the page shows right now. The other theme gets the same
    // colours from the fallbacks, so switching theme with the editor open never lands on an
    // undefined editor theme.
    const active = document.documentElement.classList.contains('dark') === (theme === 'dark')
    const token = (name: string, value: string) => (active ? tokenToHex(name, value) : value)
    monaco.editor.defineTheme(EDITOR_THEMES[theme], {
        base: theme === 'dark' ? 'vs-dark' : 'vs',
        inherit: true,
        rules: [],
        colors: {
            'editor.background': token('--background', fallback.background),
            'editorGutter.background': token('--background', fallback.background),
            'editor.lineHighlightBackground': token('--muted', fallback.muted),
            'editorLineNumber.foreground': token('--muted-foreground', fallback.mutedForeground),
        },
    })
}

/** Registers editor themes that use the app's own background, so the editor does not look pasted in. */
export function defineEditorThemes() {
    defineEditorTheme('dark')
    defineEditorTheme('light')
}

export { monaco }
