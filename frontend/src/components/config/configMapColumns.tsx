import { ageColumn, Dash, nameColumn, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { formatNumber } from '@/lib/format'
import type { ConfigMapInfo } from '@/types'
import { sortedKeys } from './bytes'

/*
 * How a config map is listed. These are module constants on purpose: the table memoises its rows
 * on the column array. The list endpoint returns no text values, so sizes live in the sheet.
 */

export const CONFIG_MAP_NOUN = { one: 'config map', other: 'config maps' }

/** Every key of a config map, whether its value is text or binary. */
function allKeys(configMap: ConfigMapInfo): string[] {
    return [...(configMap.keys ?? []), ...(configMap.binaryData ?? []).map(({ key }) => key)]
}

export const configMapKey = (configMap: ConfigMapInfo) => `${configMap.namespace}/${configMap.name}`
export const configMapSearchText = (configMap: ConfigMapInfo) =>
    `${configMap.name} ${configMap.namespace} ${allKeys(configMap).join(' ')}`
export const configMapRowLabel = (configMap: ConfigMapInfo) => `Open details for config map ${configMap.name}`

const keyCount = (configMap: ConfigMapInfo) => allKeys(configMap).length

const keysColumn: Column<ConfigMapInfo> = {
    key: 'keys',
    header: 'Keys',
    width: '5.5rem',
    align: 'right',
    sortable: true,
    sortingFn: (a, b) => keyCount(a) - keyCount(b),
    render: (configMap) => (
        <span className={keyCount(configMap) === 0 ? 'tabular-nums text-muted-foreground' : 'tabular-nums'}>
            {formatNumber(keyCount(configMap))}
        </span>
    ),
}

const keyNamesColumn: Column<ConfigMapInfo> = {
    key: 'keyNames',
    header: 'Key names',
    width: '38%',
    hideBelow: 'md',
    mobileHidden: true,
    className: 'font-mono text-[0.8125rem] text-muted-foreground',
    title: (configMap) => (keyCount(configMap) > 0 ? sortedKeys(allKeys(configMap)).join('\n') : undefined),
    render: (configMap) => (keyCount(configMap) > 0 ? sortedKeys(allKeys(configMap)).join(', ') : <Dash />),
}

export const configMapColumns: Column<ConfigMapInfo>[] = [
    nameColumn<ConfigMapInfo>(), keysColumn, keyNamesColumn, ageColumn<ConfigMapInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const configMapColumnsAllNamespaces = withNamespaceColumn<ConfigMapInfo>([
    nameColumn(), keysColumn, { ...keyNamesColumn, hideBelow: 'lg' }, ageColumn(),
])
