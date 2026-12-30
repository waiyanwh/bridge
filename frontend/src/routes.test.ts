import { describe, expect, it } from 'vitest'
import { appRoutes, commandItems, detailRoutes, isRouteActive, matchRoute, navigationGroups } from './routes'

describe('route registry', () => {
    it('uses unique paths and labels', () => {
        expect(new Set(appRoutes.map((route) => route.path)).size).toBe(appRoutes.length)
        expect(new Set(appRoutes.map((route) => route.label)).size).toBe(appRoutes.length)
    })

    it('drives navigation and command items from registered routes', () => {
        const navigationPaths = navigationGroups.flatMap((group) => group.items.map((item) => item.path))
        expect(navigationPaths).toEqual(commandItems.map((item) => item.path))
        expect(navigationPaths).not.toContain('/settings')
    })

    it('gives every navigation item its own icon', () => {
        const icons = commandItems.map((item) => item.icon)
        expect(new Set(icons).size).toBe(icons.length)
    })

    it('declares a data scope for every page', () => {
        for (const route of [...appRoutes, ...detailRoutes]) {
            expect(['namespaced', 'cluster', 'global']).toContain(route.scope)
        }
        // Pages that must stay reachable without a cluster connection.
        expect(matchRoute('/settings')?.scope).toBe('global')
        expect(matchRoute('/cloud-accounts')?.scope).toBe('global')
    })

    it('resolves detail pages and rejects unknown paths', () => {
        expect(matchRoute('/namespaces/kube-system')?.label).toBe('Namespace')
        expect(matchRoute('/crds/cert-manager.io/v1/certificates')?.scope).toBe('namespaced')
        expect(matchRoute('/does-not-exist')).toBeUndefined()
    })

    it('treats detail pages as part of their section without matching lookalike paths', () => {
        expect(isRouteActive('/namespaces/kube-system', '/namespaces')).toBe(true)
        expect(isRouteActive('/pods', '/pvs')).toBe(false)
        expect(isRouteActive('/pvcs', '/pvs')).toBe(false)
        expect(isRouteActive('/pods', '/')).toBe(false)
    })
})
