import { useMemo, useState } from 'react'
import { Bell } from 'lucide-react'
import {
    EVENT_NOUN,
    EVENTS_NEWEST_FIRST,
    EventCard,
    EventDetailSheet,
    eventColumns,
    eventColumnsAllNamespaces,
    eventKey,
    eventRowLabel,
    eventSearchText,
    isWarningEvent,
    toEventRows,
} from '@/components/events'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { Label } from '@/components/ui/label'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { Switch } from '@/components/ui/switch'
import { ALL_NAMESPACES, useActiveNamespace, useEvents, useUrlDetailSelection } from '@/hooks'

const WARNING_NOUN = { one: 'warning', other: 'warnings' }

export function EventsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useEvents(apiNamespace)
    const [warningsOnly, setWarningsOnly] = useState(false)

    const events = query.data?.events
    const rows = useMemo(() => (events ? toEventRows(events) : undefined), [events])
    const shown = useMemo(() => (warningsOnly ? rows?.filter(isWarningEvent) : rows), [rows, warningsOnly])
    // Looked up among all events, so the open one is not reported as gone when the filter hides it.
    const selection = useUrlDetailSelection(rows, eventKey)
    const hiddenByFilter = (rows?.length ?? 0) - (shown?.length ?? 0)
    const where = isAll ? 'this cluster' : namespace

    return (
        <>
            <PageHeader
                title="Events"
                description={`What Kubernetes reported in the last hour or so ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={shown}
                query={query}
                columns={isAll ? eventColumnsAllNamespaces : eventColumns}
                keyExtractor={eventKey}
                itemName={warningsOnly ? WARNING_NOUN : EVENT_NOUN}
                searchValue={eventSearchText}
                searchPlaceholder="Search events…"
                defaultSort={EVENTS_NEWEST_FIRST}
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={eventRowLabel}
                mobileRender={(event) => <EventCard event={event} showNamespace={isAll} />}
                toolbar={
                    <div className="flex h-11 shrink-0 items-center gap-2 sm:h-9">
                        <Switch id="events-warnings-only" checked={warningsOnly} onCheckedChange={setWarningsOnly} />
                        <Label htmlFor="events-warnings-only" className="flex h-full cursor-pointer items-center font-normal">
                            Warnings only
                        </Label>
                    </div>
                }
                empty={warningsOnly && hiddenByFilter > 0 ? {
                    icon: Bell,
                    title: `No warnings in ${where}`,
                    description: 'Nothing recorded here in the last hour or so is a warning.',
                    action: (
                        <Button variant="outline" size="sm" onClick={() => setWarningsOnly(false)}>
                            Show all events
                        </Button>
                    ),
                } : {
                    icon: Bell,
                    title: `No events in ${where}`,
                    description: 'Kubernetes keeps events for about an hour. Nothing has been recorded since then.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <EventDetailSheet
                event={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
