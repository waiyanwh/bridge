import { ArrowRight, Globe } from 'lucide-react'
import type { IngressBackend, IngressInfo, IngressRule, IngressTLS } from '@/api'
import { ResourceEvents } from '@/components/events'
import { Capped, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { AddressList, OpenLink } from './AddressList'
import { ANY_HOST } from './ingressColumns'
import { backendLabel, hostUrl } from './ingressRouting'

interface IngressDetailSheetProps {
    ingress: IngressInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The ingress has left the list. */
    isGone?: boolean
}

export function IngressDetailSheet({ ingress, open, onOpenChange, isGone = false }: IngressDetailSheetProps) {
    if (!ingress) return null
    const { name, namespace } = ingress

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: <IngressOverview key={`${namespace}/${name}`} ingress={ingress} />,
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="Ingress" name={name} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Ingress"
            icon={Globe}
            name={name}
            namespace={namespace}
            yaml={{ resourceType: 'ingresses' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

const RULE_NOUN = { one: 'rule', other: 'rules' }
const PATH_NOUN = { one: 'path', other: 'paths' }
const CERTIFICATE_NOUN = { one: 'certificate', other: 'certificates' }
const HOST_NOUN = { one: 'host', other: 'hosts' }
/** Rendered at first; a shared ingress can carry hundreds of each. */
const INITIAL_RULES = 10
const INITIAL_PATHS = 10
const INITIAL_CERTIFICATES = 10
const INITIAL_HOSTS = 10

function IngressOverview({ ingress }: { ingress: IngressInfo }) {
    const { addresses, rules, tls, defaultBackend } = ingress

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Class">
                        {ingress.class ? (
                            <span className="font-mono text-[0.8125rem]">{ingress.class}</span>
                        ) : (
                            <span className="text-muted-foreground">
                                None. The cluster's default ingress controller handles it, if there is one.
                            </span>
                        )}
                    </DetailItem>
                    <DetailItem label="Default backend">
                        {defaultBackend ? (
                            <>
                                <Backend backend={defaultBackend} />
                                <span className="block text-xs text-muted-foreground">Gets the requests that no rule matches.</span>
                            </>
                        ) : null}
                    </DetailItem>
                    <DetailItem label="Age">{ingress.age}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title={addresses.length > 1 ? `Addresses (${addresses.length})` : 'Address'}>
                {addresses.length > 0 ? (
                    <AddressList entries={addresses.map((value) => ({ value, caption: 'Published by the ingress controller' }))} />
                ) : (
                    <p className="text-sm text-muted-foreground">
                        No address has been published. The ingress controller may still be setting it up, or no controller
                        handles this class.
                    </p>
                )}
            </DetailSection>

            <DetailSection title={rules.length > 0 ? `Rules (${rules.length})` : 'Rules'}>
                {rules.length > 0 ? (
                    <Capped items={rules} limit={INITIAL_RULES} noun={RULE_NOUN}>
                        {(visible) => (
                            <ul className="divide-y rounded-md border bg-surface">
                                {visible.map((rule, index) => (
                                    <Rule key={`${rule.host}-${index}`} rule={rule} tls={tls} hasDefaultBackend={Boolean(defaultBackend)} />
                                ))}
                            </ul>
                        )}
                    </Capped>
                ) : (
                    <p className="text-sm text-muted-foreground">
                        {defaultBackend
                            ? 'None. Every request that reaches this ingress goes to the default backend.'
                            : 'None, and there is no default backend. This ingress routes nothing.'}
                    </p>
                )}
            </DetailSection>

            <DetailSection title={tls.length > 0 ? `TLS (${tls.length})` : 'TLS'}>
                {tls.length > 0 ? (
                    <Capped items={tls} limit={INITIAL_CERTIFICATES} noun={CERTIFICATE_NOUN}>
                        {(visible) => (
                            <ul className="divide-y rounded-md border bg-surface">
                                {visible.map((entry, index) => <Certificate key={`${entry.secretName}-${index}`} entry={entry} />)}
                            </ul>
                        )}
                    </Capped>
                ) : (
                    <p className="text-sm text-muted-foreground">
                        This ingress names no certificates. Its controller may still serve HTTPS, for example with a
                        certificate set in annotations.
                    </p>
                )}
            </DetailSection>
        </SheetSections>
    )
}

function Rule({ rule, tls, hasDefaultBackend }: { rule: IngressRule; tls: IngressTLS[]; hasDefaultBackend: boolean }) {
    const url = hostUrl(rule.host, tls)
    return (
        <li className="space-y-1.5 py-1.5 pl-3 pr-1.5">
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 py-1">
                    {rule.host ? (
                        <p className="font-mono text-xs font-medium [overflow-wrap:anywhere]">{rule.host}</p>
                    ) : (
                        <p className="text-xs font-medium">{ANY_HOST}</p>
                    )}
                    {rule.host.startsWith('*.') ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">Wildcard: the asterisk stands for one subdomain.</p>
                    ) : null}
                </div>
                {rule.host ? (
                    <div className="flex shrink-0 items-center gap-0.5">
                        {url ? <OpenLink url={url} /> : null}
                        <CopyButton value={rule.host} label="Copy host name" />
                    </div>
                ) : null}
            </div>
            {rule.paths.length > 0 ? (
                <Capped items={rule.paths} limit={INITIAL_PATHS} noun={PATH_NOUN}>
                    {(visible) => (
                        <ul className="space-y-2.5 pb-1 pr-1.5 text-xs sm:space-y-1.5">
                            {visible.map((path, index) => (
                                // On a phone the backend goes under its path: half a screen each breaks both mid-word.
                                <li
                                    key={`${path.path}-${index}`}
                                    className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]"
                                >
                                    <span className="col-span-2 min-w-0 [overflow-wrap:anywhere] sm:col-span-1">
                                        {path.path ? <span className="font-mono">{path.path}</span> : 'Every path'}
                                        {path.pathType ? <span className="text-muted-foreground"> {path.pathType}</span> : null}
                                    </span>
                                    <ArrowRight className="mt-0.5 h-3 w-3 self-start text-muted-foreground" aria-label="goes to" />
                                    <span className="min-w-0"><Backend backend={path.backend} /></span>
                                </li>
                            ))}
                        </ul>
                    )}
                </Capped>
            ) : (
                <p className="pb-1 text-xs text-muted-foreground">
                    No paths. {hasDefaultBackend
                        ? 'Requests for this host go to the default backend.'
                        : 'There is no default backend either, so the controller decides what to answer.'}
                </p>
            )}
        </li>
    )
}

function Backend({ backend }: { backend: IngressBackend }) {
    const label = backendLabel(backend)
    if (!label) return <span className="text-muted-foreground">No backend</span>
    return (
        <span className="[overflow-wrap:anywhere]">
            {label.kind ? <span className="text-muted-foreground">{label.kind}/</span> : null}
            <span className="font-mono text-[0.8125rem]">{label.name}</span>
        </span>
    )
}

function Certificate({ entry }: { entry: IngressTLS }) {
    return (
        <li className="px-3 py-2.5">
            <dl className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-xs">
                <dt className="text-muted-foreground">Secret</dt>
                <dd className="min-w-0 [overflow-wrap:anywhere]">
                    {entry.secretName
                        ? <span className="font-mono">{entry.secretName}</span>
                        : 'None named. The controller uses its default certificate.'}
                </dd>
                <dt className="text-muted-foreground">Hosts</dt>
                <dd className="min-w-0">
                    {entry.hosts.length > 0 ? (
                        <Capped items={entry.hosts} limit={INITIAL_HOSTS} noun={HOST_NOUN}>
                            {(visible) => (
                                <ul className="space-y-0.5 font-mono [overflow-wrap:anywhere]">
                                    {visible.map((host) => <li key={host}>{host}</li>)}
                                </ul>
                            )}
                        </Capped>
                    ) : 'None named. The controller decides which hosts it covers.'}
                </dd>
            </dl>
        </li>
    )
}
