import { CalendarClock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import {
    CRON_JOB_NOUN,
    CronJobDetailSheet,
    cronJobColumns,
    cronJobColumnsAllNamespaces,
    cronJobKey,
    cronJobRowLabel,
    cronJobSearchText,
} from '@/components/workloads'
import { ALL_NAMESPACES, useActiveNamespace, useCronJobs, useUrlDetailSelection } from '@/hooks'

export function CronJobsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useCronJobs(apiNamespace)
    const cronJobs = query.data?.cronJobs
    const selection = useUrlDetailSelection(cronJobs, cronJobKey)

    return (
        <>
            <PageHeader
                title="CronJobs"
                description={`Jobs that run on a schedule ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={cronJobs}
                query={query}
                columns={isAll ? cronJobColumnsAllNamespaces : cronJobColumns}
                keyExtractor={cronJobKey}
                itemName={CRON_JOB_NOUN}
                searchValue={cronJobSearchText}
                searchPlaceholder="Search cron jobs…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={cronJobRowLabel}
                empty={{
                    icon: CalendarClock,
                    title: isAll ? 'No cron jobs in this cluster' : `No cron jobs in ${namespace}`,
                    description: 'Cron jobs start a job on a schedule, for backups, reports and other recurring work.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <CronJobDetailSheet
                cronJob={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
