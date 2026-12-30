import { describe, expect, it } from 'vitest'
import { backendLabel, hostUrl } from './ingressRouting'

const tls = [{ hosts: ['shop.example.com', '*.preview.example.com'], secretName: 'cert' }]

describe('hostUrl', () => {
    it('uses HTTPS for hosts a TLS entry covers', () => {
        expect(hostUrl('shop.example.com', tls)).toBe('https://shop.example.com')
        expect(hostUrl('pr-1.preview.example.com', tls)).toBe('https://pr-1.preview.example.com')
    })

    it('uses HTTP for every other host', () => {
        expect(hostUrl('api.example.com', tls)).toBe('http://api.example.com')
        // A wildcard stands for one label only.
        expect(hostUrl('a.b.preview.example.com', tls)).toBe('http://a.b.preview.example.com')
        expect(hostUrl('shop.example.com', [{ hosts: [], secretName: '' }])).toBe('http://shop.example.com')
        expect(hostUrl('shop.example.com', undefined)).toBe('http://shop.example.com')
    })

    it('makes no link of a pattern', () => {
        expect(hostUrl('*.preview.example.com', tls)).toBeUndefined()
        expect(hostUrl('', tls)).toBeUndefined()
        expect(hostUrl('evil.example.com/path', tls)).toBeUndefined()
    })
})

describe('backendLabel', () => {
    it('names a service with its port', () => {
        expect(backendLabel({ service: { name: 'web', port: 'http' } })).toEqual({ name: 'web:http' })
        expect(backendLabel({ service: { name: 'web', port: '' } })).toEqual({ name: 'web' })
    })

    it('names another resource with its kind and group', () => {
        expect(backendLabel({ resource: { apiGroup: 'k8s.example.com', kind: 'StorageBucket', name: 'assets' } }))
            .toEqual({ kind: 'StorageBucket.k8s.example.com', name: 'assets' })
        expect(backendLabel({ resource: { kind: 'ConfigMap', name: 'page' } })).toEqual({ kind: 'ConfigMap', name: 'page' })
    })

    it('is null without a backend', () => {
        expect(backendLabel({})).toBeNull()
    })
})
