import { useEffect, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { STREAM_CONTEXT_SWITCHED, getPodExecWebSocketUrl } from '@/api'
import { ContainerPicker, useStreamContainer } from '@/components/logs'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { Kbd } from '@/components/ui/kbd'
import { useCheckContext } from '@/context/ClusterContext'
import { useProtectionGate } from '@/context/ProtectionContext'
import { useTheme, type ResolvedTheme } from '@/context/ThemeContext'
import { tokenToHex } from '@/lib/theme'
import { cn } from '@/lib/utils'

interface TerminalProps {
    namespace: string
    podName: string
    /** Container names of the pod. With more than one, a picker is shown. */
    containers?: string[]
    command?: string
}

type SessionState = 'connecting' | 'open' | 'closed' | 'switched' | 'error'

const NO_CONTAINERS: string[] = []

// The sixteen ANSI colours a shell expects, tuned to stay readable on each theme's background.
const ANSI: Record<ResolvedTheme, ITheme> = {
    dark: {
        black: '#32344a', red: '#f7768e', green: '#9ece6a', yellow: '#e0af68',
        blue: '#7aa2f7', magenta: '#ad8ee6', cyan: '#449dab', white: '#9699b3',
        brightBlack: '#565a7a', brightRed: '#ff7a93', brightGreen: '#b9f27c', brightYellow: '#ff9e64',
        brightBlue: '#7da6ff', brightMagenta: '#bb9af7', brightCyan: '#0db9d7', brightWhite: '#c8cbe0',
    },
    light: {
        black: '#1f2328', red: '#b3261e', green: '#1a7f37', yellow: '#8a5a00',
        blue: '#0b57d0', magenta: '#8250df', cyan: '#0f6e84', white: '#6e7781',
        brightBlack: '#57606a', brightRed: '#cf222e', brightGreen: '#2da44e', brightYellow: '#9a6700',
        brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#1b7c83', brightWhite: '#8c959f',
    },
}

function terminalTheme(theme: ResolvedTheme): ITheme {
    const background = tokenToHex('--background', theme === 'dark' ? '#0d1017' : '#f9fafb')
    return {
        ...ANSI[theme],
        background,
        foreground: tokenToHex('--foreground', theme === 'dark' ? '#eceef2' : '#12161f'),
        cursor: tokenToHex('--primary', '#8b8df7'),
        cursorAccent: background,
        selectionBackground: tokenToHex('--accent', '#262a40'),
    }
}

const stateText: Record<SessionState, { label: string; dot: string }> = {
    connecting: { label: 'Connecting', dot: 'bg-status-warning' },
    open: { label: 'Connected', dot: 'bg-status-success' },
    closed: { label: 'Session ended', dot: 'bg-status-neutral' },
    switched: { label: 'Cluster switched', dot: 'bg-status-neutral' },
    error: { label: 'Disconnected', dot: 'bg-status-danger' },
}

/** An interactive shell in a pod's container. The session ends when this component unmounts. Key it by the pod. */
export function Terminal({ namespace, podName, containers = NO_CONTAINERS, command }: TerminalProps) {
    const hostRef = useRef<HTMLDivElement>(null)
    const termRef = useRef<XTerm | null>(null)
    const { resolvedTheme } = useTheme()
    const [state, setState] = useState<SessionState>('connecting')
    const [attempt, setAttempt] = useState(0)
    const { container, shown, choose } = useStreamContainer(containers)
    const checkContext = useCheckContext()
    const { locked } = useProtectionGate()

    useEffect(() => {
        const host = hostRef.current
        if (!host) return
        setState('connecting')

        let stop = () => {}
        // Started on the next tick, so a mount that is undone straight away (React's development
        // double-mount, or a sheet closed as it opens) never opens a session at all.
        const starting = window.setTimeout(() => {
            const term = new XTerm({
                cursorBlink: true,
                fontSize: 13,
                lineHeight: 1.2,
                fontFamily: 'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace',
                theme: terminalTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
            })
            const fit = new FitAddon()
            term.loadAddon(fit)
            term.open(host)
            termRef.current = term

            const socket = new WebSocket(getPodExecWebSocketUrl(namespace, podName, container, command))
            socket.binaryType = 'arraybuffer'
            let active = true

            const fitToHost = () => {
                // Fitting a hidden terminal (zero size) would shrink it to nothing.
                if (host.clientWidth === 0 || host.clientHeight === 0) return
                fit.fit()
                if (socket.readyState === WebSocket.OPEN) {
                    socket.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }))
                }
            }

            const decoder = new TextDecoder()
            socket.onopen = () => {
                if (!active) return
                setState('open')
                fitToHost()
                term.focus()
            }
            socket.onmessage = (event) => {
                if (!active) return
                term.write(event.data instanceof ArrayBuffer ? decoder.decode(event.data, { stream: true }) : String(event.data))
            }
            socket.onerror = () => {
                if (!active) return
                setState('error')
                // A browser does not say why a WebSocket was refused. The cluster may have been locked elsewhere.
                checkContext()
            }
            socket.onclose = (event) => {
                if (!active) return
                if (event.code === STREAM_CONTEXT_SWITCHED) {
                    setState('switched')
                    checkContext()
                    return
                }
                setState((current) => (current === 'error' ? current : 'closed'))
            }

            const input = term.onData((data) => {
                if (socket.readyState === WebSocket.OPEN) socket.send(data)
            })

            // One observer covers window resizes, the sheet being maximised and the tab becoming visible.
            let frame = 0
            const observer = new ResizeObserver(() => {
                cancelAnimationFrame(frame)
                frame = requestAnimationFrame(fitToHost)
            })
            observer.observe(host)
            fitToHost()

            stop = () => {
                active = false
                cancelAnimationFrame(frame)
                observer.disconnect()
                input.dispose()
                socket.close()
                term.dispose()
                termRef.current = null
            }
        }, 0)

        return () => {
            window.clearTimeout(starting)
            stop()
        }
    }, [namespace, podName, container, command, attempt, checkContext])

    useEffect(() => {
        // Follow the app theme without restarting the session.
        if (termRef.current) termRef.current.options.theme = terminalTheme(resolvedTheme)
    }, [resolvedTheme])

    const { label, dot } = stateText[state]
    const ended = state === 'closed' || state === 'error'

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2">
                <span className="flex min-w-[7.5rem] items-center gap-2 text-xs text-muted-foreground" role="status">
                    <span className={cn('h-2 w-2 shrink-0 rounded-full', dot)} aria-hidden="true" />
                    {label}
                </span>
                <ContainerPicker containers={containers} value={shown ?? ''} onChange={choose} />
                {ended ? null : (
                    // Escape and Tab belong to the shell while it has focus, so the way out is said here.
                    <span className="ml-auto hidden text-xs text-muted-foreground sm:inline">
                        Esc goes to the shell. Press <Kbd>Shift</Kbd> <Kbd>Esc</Kbd> to leave the terminal.
                    </span>
                )}
                {ended ? (
                    <GuardedButton icon={RotateCw} variant="outline" size="sm" className="ml-auto h-8" onClick={() => setAttempt((value) => value + 1)}>
                        Reconnect
                    </GuardedButton>
                ) : null}
            </div>
            {state === 'error' ? (
                <p role="alert" className="shrink-0 border-b bg-muted/40 px-3 py-2 text-xs text-status-danger">
                    {locked
                        ? 'This cluster is protected, and a shell can change anything in it. Unlock the cluster to open one.'
                        : "Couldn't open a shell in this container. It may not be running, may have no shell installed, or you may not be allowed to exec into it."}
                </p>
            ) : null}
            {state === 'switched' ? (
                // No way to reconnect: the new cluster does not have this pod.
                <p role="status" className="shrink-0 border-b bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                    The cluster was switched. Bridge is now connected to another one, so this session has ended.
                </p>
            ) : null}
            <div className="min-h-0 flex-1 bg-background p-2">
                <div ref={hostRef} className="h-full min-h-[18rem] w-full" />
            </div>
        </div>
    )
}
