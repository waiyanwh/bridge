import { CalendarClock } from 'lucide-react'
import { StatusDot } from '@/components/ui/status-dot'
import { EmptyState } from '@/components/ui/state'
import { eventTone } from '@/lib/status'
import { formatNumber } from '@/lib/format'
import type { EventInfo } from '@/api'
import { eventAge, eventObject, eventOccurrences, eventSeenAt, toEventRows } from './eventRows'

interface EventsListProps {
    events: EventInfo[]
    /** Hide the involved object, when every event is about the resource being looked at. */
    hideObject?: boolean
    emptyDescription?: string
}

/**
 * Events as a list rather than a grid: messages are sentences of unpredictable length, so each
 * event gets a full-width line for its message instead of a squeezed table cell.
 */
export function EventsList({ events, hideObject = false, emptyDescription }: EventsListProps) {
    if (events.length === 0) {
        return (
            <EmptyState
                size="sm"
                icon={CalendarClock}
                title="No recent events"
                description={emptyDescription ?? 'Kubernetes keeps events for about an hour. Nothing has been recorded since then.'}
            />
        )
    }

    return (
        <ul className="divide-y rounded-lg border bg-surface">
            {toEventRows(events).map((event) => (
                <li key={event.key} className="px-3.5 py-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <StatusDot tone={eventTone(event.type)} label={event.reason || event.type || 'Unknown'} />
                        {eventOccurrences(event) > 1 ? (
                            <span className="text-xs tabular-nums text-muted-foreground">×{formatNumber(eventOccurrences(event))}</span>
                        ) : null}
                        <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" title={eventSeenAt(event) || undefined}>
                            {eventAge(event.lastSeenAge)}
                        </span>
                    </div>
                    {event.message ? <p className="mt-1 text-sm [overflow-wrap:anywhere]">{event.message}</p> : null}
                    {!hideObject ? (
                        <p className="mt-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {eventObject(event)}
                            {event.objectNs ? <span className="font-sans"> in {event.objectNs}</span> : null}
                        </p>
                    ) : null}
                </li>
            ))}
        </ul>
    )
}
