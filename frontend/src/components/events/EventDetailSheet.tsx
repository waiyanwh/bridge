import { Bell } from 'lucide-react'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { CopyButton } from '@/components/ui/copy-button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { StatusDot } from '@/components/ui/status-dot'
import { Tooltip } from '@/components/ui/tooltip'
import { formatNumber } from '@/lib/format'
import { eventTone } from '@/lib/status'
import { eventAge, eventObject, eventOccurrences, eventSeenAt, type EventRow } from './eventRows'

interface EventDetailSheetProps {
    event: EventRow | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The event has left the list: Kubernetes drops events after about an hour. */
    isGone?: boolean
}

/** One event with its whole message, which the list cuts to two lines. */
export function EventDetailSheet({ event, open, onOpenChange, isGone = false }: EventDetailSheetProps) {
    if (!event) return null
    const seenAt = eventSeenAt(event)

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Event"
            icon={Bell}
            // Events have generated names nobody uses; people know them by the object they are about.
            name={eventObject(event)}
            namespace={event.namespace || undefined}
            status={<StatusDot tone={eventTone(event.type)} label={event.reason || event.type || 'Unknown'} />}
            isGone={isGone}
        >
            <SheetSections>
                <DetailSection
                    title="Message"
                    action={event.message ? (
                        <Tooltip content="Copy message" asChild>
                            <CopyButton value={event.message} label="Copy message" />
                        </Tooltip>
                    ) : undefined}
                >
                    {event.message ? (
                        <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{event.message}</p>
                    ) : (
                        <p className="text-sm text-muted-foreground">This event has no message.</p>
                    )}
                </DetailSection>

                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Type">{event.type}</DetailItem>
                        <DetailItem label="Reason">{event.reason}</DetailItem>
                        <DetailItem label="Object kind">{event.objectKind}</DetailItem>
                        <DetailItem label="Object name" mono>{event.objectName}</DetailItem>
                        <DetailItem label="Occurrences">
                            <span className="tabular-nums">{formatNumber(eventOccurrences(event))}</span>
                        </DetailItem>
                        <DetailItem label="First seen">{eventAge(event.firstSeen)}</DetailItem>
                        <DetailItem label="Last seen">
                            {event.lastSeenAge ? <span title={seenAt || undefined}>{eventAge(event.lastSeenAge)}</span> : null}
                        </DetailItem>
                        <DetailItem label="Reported by">{event.sourceComponent}</DetailItem>
                    </DetailList>
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
