import { describe, expect, it } from 'vitest'
import type { PolicyRule, RoleBindingInfo } from '@/api'
import { clusterRoleBindingRows, indexClusterRoles, indexRoles, roleBindingRows, settledData } from './bindings'
import { describeApiGroup, describeResource, isNonResourceRule, isSystemName, parseSubject, summarizeRole } from './rbac'

const rule = (apiGroups: string[] | null, resources: string[] | null, verbs: string[]): PolicyRule => ({ apiGroups, resources, verbs })

describe('summarizeRole', () => {
    it('marks every verb on every resource in every group as full access', () => {
        const summary = summarizeRole({ rules: [rule(['*'], ['*'], ['*']), rule(null, null, ['*'])] })
        expect(summary.markers).toEqual(['full-access'])
        expect(summary.rank).toBe(0)
        // Full access reads secrets too, so a search for "secrets" finds it.
        expect(summary.markerText).toContain('reads secrets')
    })

    it('marks a wildcard limited to some API groups separately', () => {
        expect(summarizeRole({ rules: [rule(['apps'], ['*'], ['*'])] }).markers).toEqual(['wildcard'])
        expect(summarizeRole({ rules: [rule([''], ['*'], ['*'])] }).markers).toEqual(['wildcard', 'reads-secrets'])
    })

    it('marks get, list or watch on secrets, each of which returns the values', () => {
        expect(summarizeRole({ rules: [rule([''], ['secrets'], ['get'])] }).markers).toEqual(['reads-secrets'])
        expect(summarizeRole({ rules: [rule([''], ['pods', 'secrets'], ['list'])] }).markers).toEqual(['reads-secrets'])
        expect(summarizeRole({ rules: [rule(['*'], ['*'], ['watch'])] }).markers).toEqual(['reads-secrets'])
    })

    it('does not mark writing secrets, or secrets of another API group', () => {
        expect(summarizeRole({ rules: [rule([''], ['secrets'], ['create', 'delete'])] }).markers).toEqual([])
        expect(summarizeRole({ rules: [rule(['example.org'], ['secrets'], ['get'])] }).markers).toEqual([])
        expect(summarizeRole({ rules: [rule([''], ['pods'], ['get', 'list', 'watch'])] }).markers).toEqual([])
    })

    it('copes with a role without rules and with rules about non-resource URLs', () => {
        expect(summarizeRole({ rules: [] }).rank).toBe(3)
        expect(summarizeRole({ rules: null }).markers).toEqual([])
        expect(summarizeRole({ rules: [rule(null, null, ['get'])] }).markers).toEqual([])
        expect(isNonResourceRule(rule(null, null, ['get']))).toBe(true)
        expect(isNonResourceRule(rule([''], ['pods'], ['get']))).toBe(false)
    })
})

describe('rule values', () => {
    it('reads the core group as "core" and * as "all"', () => {
        expect(describeApiGroup('').text).toBe('core')
        expect(describeApiGroup('*').text).toBe('all')
        expect(describeApiGroup('apps')).toEqual({ text: 'apps', title: 'apps', literal: true })
        expect(describeResource('*').text).toBe('all')
        expect(describeResource('pods/log').literal).toBe(true)
    })
})

describe('parseSubject', () => {
    it('splits at the first colon only', () => {
        expect(parseSubject('Group:system:serviceaccounts:kube-system')).toEqual({ kind: 'Group', name: 'system:serviceaccounts:kube-system' })
        expect(parseSubject('User:arn:aws:iam::111122223333:role/admin')).toEqual({ kind: 'User', name: 'arn:aws:iam::111122223333:role/admin' })
        expect(parseSubject('ServiceAccount:builder')).toEqual({ kind: 'ServiceAccount', name: 'builder' })
        expect(parseSubject('odd')).toEqual({ kind: '', name: 'odd' })
    })
})

describe('binding rows', () => {
    const binding = (overrides: Partial<RoleBindingInfo>): RoleBindingInfo => ({
        name: 'b', namespace: 'default', roleRef: 'view', roleKind: 'ClusterRole', subjects: ['User:alice'], age: '3d', ...overrides,
    })
    const roles = indexRoles([{ name: 'editor', namespace: 'default', rules: [], age: '1d' }])
    const clusterRoles = indexClusterRoles([{ name: 'view', rules: [], age: '1d' }])

    it('flags a role that is not in the list, in the right scope', () => {
        const rows = roleBindingRows([
            binding({ name: 'a' }),
            binding({ name: 'b', roleRef: 'gone' }),
            binding({ name: 'c', roleKind: 'Role', roleRef: 'editor' }),
            binding({ name: 'd', roleKind: 'Role', roleRef: 'editor', namespace: 'payments' }),
        ], { roles, clusterRoles })
        expect(rows?.map((row) => row.roleState)).toEqual(['found', 'missing', 'found', 'missing'])
    })

    it('flags nothing while the roles are unknown', () => {
        const rows = roleBindingRows([binding({ roleRef: 'gone' }), binding({ roleKind: 'Role' })], {})
        expect(rows?.map((row) => row.roleState)).toEqual(['unknown', 'unknown'])
        expect(roleBindingRows(undefined, {})).toBeUndefined()
    })

    it('keeps a row while nothing about it changed, and replaces it when its role appears', () => {
        const source = binding({ roleRef: 'later' })
        const [first] = roleBindingRows([source], { clusterRoles }) ?? []
        const [again] = roleBindingRows([source], { clusterRoles }) ?? []
        expect(again).toBe(first)
        const [found] = roleBindingRows([source], { clusterRoles: new Set(['later']) }) ?? []
        expect(found).not.toBe(first)
        expect(found.roleState).toBe('found')
    })

    it('makes subjects and flags searchable', () => {
        const [row] = clusterRoleBindingRows([{ name: 'system:node', roleRef: 'system:node', roleKind: 'ClusterRole', subjects: [], age: '9d' }], { clusterRoles }) ?? []
        expect(row.subjects).toEqual([])
        expect(row.searchText).toContain('no subjects')
        expect(row.searchText).toContain('role not found')
        expect(isSystemName(row.name)).toBe(true)
    })
})

describe('settledData', () => {
    const settled = { data: ['view'], isError: false, isFetching: false, isFetchedAfterMount: false }

    it('uses a list that is current, also while a later refresh of it runs', () => {
        expect(settledData(settled)).toEqual(['view'])
        expect(settledData({ ...settled, isFetching: true, isFetchedAfterMount: true })).toEqual(['view'])
    })

    it('does not use a list that failed to refresh, or an old one that is being replaced', () => {
        expect(settledData({ ...settled, isError: true })).toBeUndefined()
        expect(settledData({ ...settled, isFetching: true })).toBeUndefined()
    })
})
