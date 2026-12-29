import { QueryBoundary } from '@/components/resource/QueryBoundary'
import { useEvents } from '@/hooks'
import { EventsList } from './EventsList'

interface ResourceEventsProps {
    namespace: string
    /** Kind as Kubernetes spells it: `Pod`, `Deployment`, `StatefulSet`. */
    kind: string
    name: string
}

/** Recent events about one resource, for the Events tab of its detail sheet. */
export function ResourceEvents({ namespace, kind, name }: ResourceEventsProps) {
    const events = useEvents(namespace, `involvedObject.kind=${kind},involvedObject.name=${name}`)
    return (
        <QueryBoundary query={events} what="events">
            {(data) => <EventsList events={data.events ?? []} hideObject />}
        </QueryBoundary>
    )
}
