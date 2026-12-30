import { Dash, namespaceColumn, TextOrDash } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { formatNumber } from '@/lib/format'
import { eventTone } from '@/lib/status'
import { eventAge, eventObject, eventOccurrences, eventSeenAt, type EventRow } from './eventRows'

/*
 * How an event is listed. Module constants on purpose: the table memoises its rows on the column array.
 */

export const EVENT_NOUN = { one: 'event', other: 'events' }
export const eventKey = (event: EventRow) => event.key
export const eventSearchText = (event: EventRow) =>
    `${event.type} ${event.reason} ${eventObject(event)} ${event.objectNs} ${event.message} ${event.sourceComponent}`
export const eventRowLabel = (event: EventRow) =>
    `Open details for ${event.type.toLowerCase()} event ${event.reason} on ${eventObject(event)}`

const typeColumn: Column<EventRow> = {
    key: 'type',
    header: 'Type',
    width: '6rem',
    sortable: true,
    // The dot beside the reason carries the type where there is no room for this column.
    hideBelow: 'lg',
    className: 'text-muted-foreground',
    title: (event) => event.type || undefined,
    render: (event) => <TextOrDash value={event.type} />,
}

const reasonColumn: Column<EventRow> = {
    key: 'reason',
    header: 'Reason',
    width: '11.5rem',
    sortable: true,
    render: (event) => <StatusDot tone={eventTone(event.type)} label={event.reason || event.type || 'Unknown'} />,
}

const objectColumn: Column<EventRow> = {
    key: 'object',
    header: 'Object',
    width: '22%',
    primary: true,
    sortable: true,
    sortingFn: (a, b) => eventObject(a).localeCompare(eventObject(b), undefined, { numeric: true }),
    className: 'font-mono text-[0.8125rem]',
    title: eventObject,
    render: (event) => (
        <>
            <span className="text-muted-foreground">{event.objectKind}/</span>
            {event.objectName}
        </>
    ),
}

const messageColumn: Column<EventRow> = {
    key: 'message',
    header: 'Message',
    wrap: true,
    hideBelow: 'sm',
    render: (event) => (
        // Two lines here; the details show all of it.
        <p className="line-clamp-2 [overflow-wrap:anywhere]" title={event.message || undefined}>
            {event.message ? event.message : <Dash />}
        </p>
    ),
}

const countColumn: Column<EventRow> = {
    key: 'count',
    header: 'Count',
    width: '6rem',
    align: 'right',
    sortable: true,
    hideBelow: 'lg',
    sortingFn: (a, b) => eventOccurrences(a) - eventOccurrences(b),
    render: (event) => (
        <span className={eventOccurrences(event) > 1 ? 'tabular-nums' : 'tabular-nums text-muted-foreground'}>
            {formatNumber(eventOccurrences(event))}
        </span>
    ),
}

const lastSeenColumn: Column<EventRow> = {
    key: 'lastSeen',
    header: 'Last seen',
    width: '7.5rem',
    sortable: true,
    // Ascending is newest first, as for every age column. The timestamp sorts exactly; the age is rounded.
    sortingFn: (a, b) => eventSeenAt(b).localeCompare(eventSeenAt(a)),
    className: 'tabular-nums text-muted-foreground',
    title: (event) => eventSeenAt(event) || undefined,
    render: (event) => <TextOrDash value={eventAge(event.lastSeenAge)} />,
}

export const eventColumns: Column<EventRow>[] = [typeColumn, reasonColumn, objectColumn, messageColumn, countColumn, lastSeenColumn]

/** With the namespace of the object beside it. Events about nodes and other cluster-scoped objects have none. */
export const eventColumnsAllNamespaces: Column<EventRow>[] = [
    { ...typeColumn, hideBelow: 'xl' },
    reasonColumn,
    objectColumn,
    namespaceColumn<EventRow>({
        width: '13%',
        hideBelow: 'lg',
        title: (event) => event.namespace || undefined,
        render: (event) => <TextOrDash value={event.namespace} />,
    }),
    messageColumn,
    countColumn,
    lastSeenColumn,
]

export const EVENTS_NEWEST_FIRST = { key: 'lastSeen', direction: 'asc' } as const

/** An event in the stacked layout of narrow screens. */
export function EventCard({ event, showNamespace }: { event: EventRow; showNamespace: boolean }) {
    return (
        <div>
            <div className="flex items-center gap-x-3">
                <StatusDot tone={eventTone(event.type)} label={event.reason || event.type || 'Unknown'} className="min-w-0" />
                {eventOccurrences(event) > 1 ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">×{formatNumber(eventOccurrences(event))}</span>
                ) : null}
                <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">{eventAge(event.lastSeenAge)}</span>
            </div>
            {event.message ? <p className="mt-1 line-clamp-4 text-sm [overflow-wrap:anywhere]">{event.message}</p> : null}
            <p className="mt-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {eventObject(event)}
                {showNamespace && event.namespace ? <span className="font-sans"> in {event.namespace}</span> : null}
            </p>
        </div>
    )
}
