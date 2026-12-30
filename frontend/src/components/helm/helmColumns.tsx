import type { HelmReleaseInfo } from '@/api'
import { nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { helmStatusLabel, releaseTone } from './helmStatus'

/*
 * How a Helm release is listed. Module constants on purpose: the table memoises its rows on the column array.
 */

export const HELM_RELEASE_NOUN = { one: 'release', other: 'releases' }
export const helmReleaseKey = (release: HelmReleaseInfo) => `${release.namespace}/${release.name}`
export const helmReleaseSearchText = (release: HelmReleaseInfo) =>
    `${release.name} ${release.namespace} ${release.chart} ${release.chartVersion} ${release.appVersion} ${release.status} ${helmStatusLabel(release.status)}`
export const helmReleaseRowLabel = (release: HelmReleaseInfo) => `Open details for Helm release ${release.name}`

export const helmReleaseColumns: Column<HelmReleaseInfo>[] = [
    nameColumn<HelmReleaseInfo>({ header: 'Release' }),
    {
        key: 'chart',
        header: 'Chart',
        width: '17%',
        sortable: true,
        hideBelow: 'md',
        sortingFn: (a, b) =>
            a.chart.localeCompare(b.chart) || a.chartVersion.localeCompare(b.chartVersion, undefined, { numeric: true }),
        title: (release) => [release.chart, release.chartVersion].filter(Boolean).join(' '),
        render: (release) => release.chart ? (
            <>
                {release.chart}
                {release.chartVersion ? <span className="text-muted-foreground"> {release.chartVersion}</span> : null}
            </>
        ) : <TextOrDash value={release.chartVersion} />,
    },
    {
        key: 'appVersion',
        header: 'App version',
        width: '8.5rem',
        sortable: true,
        hideBelow: 'xl',
        className: 'text-muted-foreground',
        title: (release) => release.appVersion,
        render: (release) => <TextOrDash value={release.appVersion} />,
    },
    {
        key: 'revision',
        header: 'Revision',
        width: '7rem',
        align: 'right',
        sortable: true,
        hideBelow: 'lg',
        render: (release) => <span className="tabular-nums">{release.revision}</span>,
    },
    {
        key: 'status',
        header: 'Status',
        width: '10.5rem',
        sortable: true,
        title: (release) => helmStatusLabel(release.status),
        render: (release) => <StatusDot tone={releaseTone(release.status)} label={helmStatusLabel(release.status)} />,
    },
    {
        key: 'updated',
        header: 'Updated',
        width: '10rem',
        sortable: true,
        hideBelow: 'sm',
        className: 'tabular-nums text-muted-foreground',
        title: (release) => release.updated,
        // To the minute; the seconds are in the tooltip and in the sheet.
        render: (release) => <TextOrDash value={release.updated.replace(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}):\d{2}$/, '$1')} />,
    },
]

/** The same columns with Namespace added, for lists that span namespaces. */
export const helmReleaseColumnsAllNamespaces = withNamespaceColumn(
    // Chart and Revision give way one tier earlier, or the release name is squeezed to a few characters.
    helmReleaseColumns.map((column): Column<HelmReleaseInfo> => {
        if (column.key === 'chart') return { ...column, hideBelow: 'lg' }
        if (column.key === 'revision') return { ...column, hideBelow: 'xl' }
        return column
    }),
)
