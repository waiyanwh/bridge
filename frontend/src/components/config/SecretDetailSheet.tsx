import { useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, KeyRound } from 'lucide-react'
import { QueryBoundary, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { InlineAlert } from '@/components/ui/state'
import { Tooltip } from '@/components/ui/tooltip'
import { useRevealSecret, useSecretDetail } from '@/hooks'
import { formatCount } from '@/lib/format'
import type { BinarySecretValue, SecretInfo } from '@/types'
import { sortedKeys } from './bytes'
import { BinaryNote } from './BinaryNote'
import { GoneNote } from './GoneNote'
import { ReferencedBy } from './ReferencedBy'
import { ValueBlock } from './ValueBlock'

interface SecretDetailSheetProps {
    secret: SecretInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The secret has left the list. */
    isGone?: boolean
}

const KEY_NOUN = { one: 'key', other: 'keys' }

/**
 * Metadata and key names of a secret. There is deliberately no Edit YAML here: the manifest
 * contains every value, and a value is only ever shown through the reveal control of its key.
 */
export function SecretDetailSheet({ secret, open, onOpenChange, isGone = false }: SecretDetailSheetProps) {
    // Counts how often the sheet was opened. Reopening it while it is still sliding out reuses the
    // mounted content; the count in the key makes that a fresh start too, with every value hidden.
    const [opening, setOpening] = useState({ open, count: 0 })
    if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) })

    if (!secret) return null
    const { name, namespace } = secret
    const keys = sortedKeys(secret.keys)

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <SheetSections>
                    <DetailSection title="Details">
                        <DetailList>
                            <DetailItem label="Type" mono>{secret.type}</DetailItem>
                            <DetailItem label="Keys">{keys.length}</DetailItem>
                            <DetailItem label="Age">{secret.age}</DetailItem>
                        </DetailList>
                    </DetailSection>

                    <DetailSection
                        title="Data"
                        action={keys.length > 0 ? (
                            <span className="text-xs tabular-nums text-muted-foreground">{formatCount(keys.length, KEY_NOUN)}</span>
                        ) : undefined}
                    >
                        {keys.length === 0 ? (
                            <p className="text-sm text-muted-foreground">This secret has no data.</p>
                        ) : (
                            // Keyed by the secret and mounted only while the sheet shows it, so revealed
                            // values are gone the moment the sheet closes or shows another secret.
                            <SecretValues key={`${namespace}/${name}/${opening.count}`} namespace={namespace} name={name} keys={keys} disabled={isGone} />
                        )}
                    </DetailSection>
                </SheetSections>
            ),
        },
        {
            value: 'used-by',
            label: 'Used by',
            content: <SecretReferences key={`${namespace}/${name}`} namespace={namespace} name={name} enabled={!isGone} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Secret"
            icon={KeyRound}
            name={name}
            namespace={namespace}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

/** Loaded when its tab is opened. The response is metadata: what references the secret, never its data. */
function SecretReferences({ namespace, name, enabled }: { namespace: string; name: string; enabled: boolean }) {
    const detail = useSecretDetail(namespace, name, enabled)
    if (!enabled && detail.data === undefined && !detail.isFetching) {
        return <GoneNote>What used it was not looked up before it was deleted.</GoneNote>
    }
    return (
        <QueryBoundary query={detail} what="what uses this secret">
            {(data) => <ReferencedBy references={data.referencedBy} unchecked={data.unchecked} what="secret" />}
        </QueryBoundary>
    )
}

interface RevealedValue {
    /** The text, or the base64 of a value that is not text. */
    value: string
    binary?: BinarySecretValue
}

interface SecretValuesProps {
    namespace: string
    name: string
    keys: string[]
    /** The secret is gone: nothing more can be revealed. */
    disabled: boolean
}

/**
 * The keys of a secret, each with its own reveal control. Revealed values exist in this
 * component's state and nowhere else: not in the query cache, not in storage, not in a toast or a
 * log line. Unmounting the component is what hides them again.
 */
function SecretValues({ namespace, name, keys, disabled }: SecretValuesProps) {
    const reveal = useRevealSecret()
    const [values, setValues] = useState<ReadonlyMap<string, RevealedValue>>(() => new Map())
    const [pendingKey, setPendingKey] = useState<string | null>(null)
    const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)

    // The button is disabled while it loads, which drops the keyboard focus; give it back afterwards.
    const trigger = useRef<HTMLButtonElement | null>(null)
    useEffect(() => {
        if (pendingKey !== null || !trigger.current) return
        const active = document.activeElement
        if (!active || active === document.body) trigger.current.focus({ preventScroll: true })
        trigger.current = null
    }, [pendingKey])

    const revealKey = (key: string) => {
        setPendingKey(key)
        setFailure(null)
        reveal.mutate(
            { namespace, name },
            {
                onSuccess: (secret) => {
                    const data = secret.data ?? {}
                    if (Object.prototype.hasOwnProperty.call(data, key)) {
                        const revealed = { value: data[key], binary: secret.binary?.[key] }
                        setValues((current) => new Map(current).set(key, revealed))
                    } else {
                        setFailure({ key, message: 'This key is no longer part of the secret.' })
                    }
                },
                onError: (error) => setFailure({ key, message: error.message }),
                onSettled: () => {
                    setPendingKey(null)
                    // The API answers with every key of the secret. Only the one that was asked for is kept.
                    reveal.reset()
                },
            },
        )
    }

    const hideKey = (key: string) => {
        setValues((current) => {
            const next = new Map(current)
            next.delete(key)
            return next
        })
    }

    return (
        <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
                Values stay hidden until you reveal them, one key at a time. They are hidden again when this panel closes.
            </p>
            <ul className="space-y-2">
                {keys.map((key) => {
                    const revealed = values.get(key)
                    const copyLabel = revealed?.binary ? 'Copy as base64' : 'Copy value'
                    return (
                        <li key={key} className="overflow-hidden rounded-md border bg-surface">
                            <div className="flex items-center justify-between gap-2 py-1 pl-3 pr-1.5">
                                <span className="min-w-0 py-1.5 font-mono text-xs font-medium [overflow-wrap:anywhere]">{key}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                    {revealed ? (
                                        <Tooltip content={copyLabel} asChild>
                                            <CopyButton
                                                value={revealed.value}
                                                label={revealed.binary ? `Copy ${key} as base64` : `Copy value of ${key}`}
                                                disabled={revealed.value === ''}
                                            />
                                        </Tooltip>
                                    ) : (
                                        <span className="px-1 text-xs text-muted-foreground">
                                            <span aria-hidden="true" className="font-mono tracking-widest">••••••••</span>
                                            <span className="sr-only">Value hidden</span>
                                        </span>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        // Same width for both labels, so the row does not move when the value appears.
                                        className="min-w-[5.5rem]"
                                        aria-label={revealed ? `Hide value of ${key}` : `Reveal value of ${key}`}
                                        aria-expanded={Boolean(revealed)}
                                        loading={pendingKey === key}
                                        disabled={disabled ? !revealed : pendingKey !== null && pendingKey !== key}
                                        onClick={(event) => {
                                            if (revealed) return hideKey(key)
                                            trigger.current = event.currentTarget
                                            revealKey(key)
                                        }}
                                    >
                                        {revealed
                                            ? <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                                            : <Eye className="h-3.5 w-3.5" aria-hidden="true" />}
                                        {revealed ? 'Hide' : 'Reveal'}
                                    </Button>
                                </div>
                            </div>
                            {revealed ? (
                                <div className="border-t">
                                    {revealed.binary
                                        ? <BinaryNote size={revealed.binary.size}>Copy it as base64 to get the exact bytes.</BinaryNote>
                                        : <ValueBlock value={revealed.value} label={`Value of ${key}`} />}
                                </div>
                            ) : null}
                            {failure?.key === key ? (
                                <InlineAlert tone="danger" className="rounded-none border-x-0 border-b-0">
                                    Couldn't reveal this value. {failure.message}
                                </InlineAlert>
                            ) : null}
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}
