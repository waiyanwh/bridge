import { describe, expect, it } from 'vitest'
import type { CRDGroup, PrinterColumn } from '@/api'
import { filterGroups, groupPath, kindPath } from './crdGroups'
import { ageSince, buildCustomResourceTable, printerCell } from './customResourceTable'
import { compileJsonPath } from './jsonPath'
import { toYaml } from './yaml'

const NOW = Date.parse('2026-01-10T00:00:00Z')

describe('compileJsonPath', () => {
    const object = {
        metadata: { annotations: { 'example.com/owner': 'platform' } },
        spec: { ports: [{ port: 80 }, { port: 443 }] },
        status: { conditions: [{ type: 'Synced', status: 'False' }, { type: 'Ready', status: 'True' }] },
    }
    it.each([
        ['.spec.ports[0].port', [80]],
        ['.spec.ports[-1].port', [443]],
        ['.spec.ports[*].port', [80, 443]],
        ['{.spec.ports[0].port}', [80]],
        ['.metadata.annotations.example\\.com/owner', ['platform']],
        [".metadata.annotations['example.com/owner']", ['platform']],
        ['.status.conditions[?(@.type=="Ready")].status', ['True']],
        ['.status.conditions[?(@.type != "Ready")].status', ['False']],
        ['.spec.missing.deeper', []],
        ['..port', []],
        ['.spec.ports[0:1]', []],
    ])('%s', (path, expected) => {
        expect(compileJsonPath(path)(object)).toEqual(expected)
    })
})

describe('buildCustomResourceTable', () => {
    const column = (name: string, type: string, jsonPath: string, priority = 0): PrinterColumn => ({ name, type, jsonPath, priority })
    const printerColumns = [
        column('Name', 'string', '.metadata.name'),
        column('Namespace', 'string', '.metadata.namespace'),
        column('Replicas', 'integer', '.spec.replicas'),
        column('Wide', 'string', '.spec.wide', 1),
        column('Age', 'date', '.metadata.creationTimestamp'),
    ]

    it('adds name and age once, and leaves wide columns to the details', () => {
        const headers = (showNamespace: boolean) => buildCustomResourceTable(printerColumns, showNamespace).columns.map((entry) => entry.header)
        expect(headers(false)).toEqual(['Name', 'Replicas', 'Age'])
        expect(headers(true)).toEqual(['Name', 'Namespace', 'Replicas', 'Age'])
        expect(buildCustomResourceTable(undefined, false).columns.map((entry) => entry.header)).toEqual(['Name', 'Age'])
    })

    it('survives objects with nothing in them', () => {
        const { columns, toRows } = buildCustomResourceTable(printerColumns, false)
        const rows = toRows([{}, { metadata: { name: 'b', creationTimestamp: '2026-01-07T00:00:00Z' }, spec: { replicas: 3 } }], NOW)
        expect(rows.map((row) => row.age)).toEqual(['', '3d'])
        expect(new Set(rows.map((row) => row.key)).size).toBe(2)
        const replicas = columns.find((entry) => entry.header === 'Replicas')!
        expect([...rows].sort(replicas.sortingFn!).map((row) => row.name)).toEqual(['', 'b'])
    })

    it('shows structured values as JSON and dates as ages', () => {
        const read = (value: unknown) => () => [value]
        expect(printerCell(column('A', 'string', '.a'), read({ b: 1 }), {}, NOW).text).toBe('{"b":1}')
        expect(printerCell(column('A', 'date', '.a'), read('2026-01-13T00:00:00Z'), {}, NOW).text).toBe('in 3d')
        expect(printerCell(column('A', 'date', '.a'), read('soon'), {}, NOW).text).toBe('soon')
        expect(ageSince('nonsense', NOW)).toBe('')
    })
})

describe('toYaml', () => {
    it('writes nested values', () => {
        expect(toYaml({ replicas: 2, ports: [{ port: 80, name: 'http' }], empty: {}, none: [], matrix: [[1, 2]] })).toBe([
            'replicas: 2',
            'ports:',
            '  - port: 80',
            '    name: http',
            'empty: {}',
            'none: []',
            'matrix:',
            '  - - 1',
            '    - 2',
        ].join('\n'))
    })

    it('quotes text that would read as something else', () => {
        expect(toYaml(['yes', '8080', 'a: b', '', '- x', '#c', 'plain text'])).toBe(
            ['- "yes"', '- "8080"', '- "a: b"', '- ""', '- "- x"', '- "#c"', '- plain text'].join('\n'))
    })

    it('writes multi-line text as a block', () => {
        expect(toYaml({ config: 'a\n\nb\n', script: 'x\ny' })).toBe('config: |\n  a\n\n  b\nscript: |-\n  x\n  y')
    })
})

describe('filterGroups', () => {
    const resource = (kind: string, name: string) => ({ kind, name, version: 'v1', namespaced: true })
    const groups: CRDGroup[] = [
        { group: 'cert-manager.io', resources: [resource('Certificate', 'certificates'), resource('Issuer', 'issuers')] },
        { group: 'argoproj.io', resources: [resource('Rollout', 'rollouts')] },
    ]
    const names = (term: string) => filterGroups(groups, term).map((group) => [group.name, group.resources.length])

    it('keeps every kind of a matching group, and matching kinds of the others', () => {
        expect(names('')).toEqual([['cert-manager.io', 2], ['argoproj.io', 1]])
        expect(names('cert-m')).toEqual([['cert-manager.io', 2]])
        expect(names('issuer')).toEqual([['cert-manager.io', 1]])
        expect(names('rollouts.argoproj.io')).toEqual([['argoproj.io', 1]])
        expect(names('nothing')).toEqual([])
    })

    it('escapes names in paths', () => {
        expect(kindPath('a/b', { ...resource('X', 'x y') })).toBe('/crds/a%2Fb/v1/x%20y')
        expect(groupPath('a&b')).toBe('/crds?open=a%26b')
    })
})
