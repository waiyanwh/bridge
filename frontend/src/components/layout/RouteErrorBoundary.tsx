import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ErrorState } from '@/components/ui/state'

interface Props {
    /** Changes whenever the user navigates; a new value clears a previous failure. */
    resetKey: string
    children: ReactNode
}

interface State {
    error: Error | null
}

/** Keeps one broken page from blanking the whole app, and recovers on the next navigation. */
export class RouteErrorBoundary extends Component<Props, State> {
    state: State = { error: null }

    static getDerivedStateFromError(error: Error): State {
        return { error }
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        console.error('Page failed to render', error, info.componentStack)
    }

    componentDidUpdate(previous: Props) {
        if (previous.resetKey !== this.props.resetKey && this.state.error) {
            this.setState({ error: null })
        }
    }

    render() {
        const { error } = this.state
        if (!error) return this.props.children

        // After Bridge is upgraded, a tab that was left open asks for script files that no longer exist.
        const isStaleBuild = /dynamically imported module|Importing a module script failed|Failed to fetch/i.test(error.message)
        return (
            <ErrorState
                title={isStaleBuild ? 'Bridge was updated' : "This page couldn't be displayed"}
                message={
                    isStaleBuild
                        ? 'Reload to finish loading the new version.'
                        : 'Something went wrong while drawing this page. Reloading usually fixes it; your cluster was not changed.'
                }
                action={
                    <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                        Reload
                    </Button>
                }
            />
        )
    }
}
