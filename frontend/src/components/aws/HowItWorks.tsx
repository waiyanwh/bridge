import { useId } from 'react'

/** What Bridge does with an AWS sign-in, in the terms of what the backend really does. */
export function HowItWorks() {
    const titleId = useId()
    return (
        <section aria-labelledby={titleId} className="mt-6 max-w-3xl">
            <h2 id={titleId} className="text-sm font-semibold">How Bridge uses an AWS sign-in</h2>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-5 text-muted-foreground">
                <li>You sign in by approving a one-time code in your browser. Bridge does this itself; the AWS CLI is not needed.</li>
                <li>
                    Bridge keeps the sign-in, the list of accounts and roles, and short-lived credentials for those roles in{' '}
                    <span className="font-mono text-foreground">~/.bridge</span> on this machine, readable only by your user account.
                </li>
                <li>For a cluster with a role mapping, Bridge creates the EKS token itself with that role. Clusters without one keep using the credentials in your kubeconfig.</li>
                <li>A sign-in is not renewed automatically. When it expires, sign in again; until then Bridge cannot connect to the clusters mapped to it.</li>
            </ul>
        </section>
    )
}
