import { describe, expect, it } from 'vitest'
import { columnsForWidth, processResourceData, type Column } from './data-table'

interface Resource {
    name: string
    restarts: number
    namespace: string
}

const data: Resource[] = [
    { name: 'api-10', restarts: 1, namespace: 'prod' },
    { name: 'api-2', restarts: 3, namespace: 'dev' },
    { name: 'worker', restarts: 0, namespace: 'prod' },
]

const columns: Column<Resource>[] = [
    { key: 'name', header: 'Name', sortable: true },
    { key: 'restarts', header: 'Restarts', sortable: true },
]

describe('processResourceData', () => {
    it('searches the configured resource text', () => {
        const result = processResourceData({
            data,
            columns,
            searchQuery: 'prod',
            searchValue: (resource) => `${resource.name} ${resource.namespace}`,
            sortConfig: null,
        })
        expect(result.map((resource) => resource.name)).toEqual(['api-10', 'worker'])
    })

    it('sorts numbers without string coercion', () => {
        const result = processResourceData({
            data,
            columns,
            searchQuery: '',
            sortConfig: { key: 'restarts', direction: 'desc' },
        })
        expect(result.map((resource) => resource.restarts)).toEqual([3, 1, 0])
    })

    it('uses natural ordering for resource names', () => {
        const result = processResourceData({
            data,
            columns,
            searchQuery: '',
            sortConfig: { key: 'name', direction: 'asc' },
        })
        expect(result.map((resource) => resource.name)).toEqual(['api-2', 'api-10', 'worker'])
    })
})

describe('columnsForWidth', () => {
    const nodes: Column<Resource>[] = [
        { key: 'name', header: 'Name', primary: true },
        { key: 'status', header: 'Status', width: '12rem' },
        { key: 'roles', header: 'Roles', width: '8rem', hideBelow: 'xl' },
        { key: 'version', header: 'Version', width: '30%', hideBelow: 'xl' },
        { key: 'pods', header: 'Pods', width: '20rem', hideBelow: 'md' },
    ]
    const keys = (width: number) => columnsForWidth(nodes, width, 16)?.map((column) => column.key)

    it('asks for cards when the table is narrow', () => {
        expect(columnsForWidth(nodes, 559, 16)).toBeNull()
        expect(keys(560)).toEqual(['name', 'status'])
    })

    it('shows optional columns from their breakpoint', () => {
        expect(keys(720)).toEqual(['name', 'status', 'pods'])
        expect(keys(1400)).toEqual(['name', 'status', 'roles', 'version', 'pods'])
    })

    it('gives up the least important column rather than the readability of names', () => {
        expect(keys(1120)).toEqual(['name', 'status', 'roles', 'pods'])
    })
})
