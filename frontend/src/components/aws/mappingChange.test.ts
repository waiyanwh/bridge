import { describe, expect, it } from 'vitest'
import { ApiError, connectionOfStoredMapping } from '@/api'
import { describeMappingChange } from './mappingChange'

const mapped = { contextName: 'ctx', clusterTitle: 'staging', roleName: 'Admin' }
const removed = { contextName: 'ctx', clusterTitle: 'staging' }

describe('describeMappingChange', () => {
    it('says which identity is in use after a reconnect', () => {
        expect(describeMappingChange(mapped, { connection: 'reconnected' })).toEqual({ tone: 'success', title: 'Role mapped', description: 'Bridge now uses Admin for staging.' })
        expect(describeMappingChange(removed, { connection: 'reconnected' })).toEqual({ tone: 'success', title: 'Mapping removed', description: 'Bridge now uses the kubeconfig credentials for staging.' })
    })

    it('does not claim a reconnect to a cluster that is not active', () => {
        expect(describeMappingChange(mapped, { connection: 'unchanged' })).toEqual({ tone: 'success', title: 'Role mapped', description: 'Bridge uses Admin for staging when you switch to it.' })
    })

    it('warns with the reason when the reconnect failed', () => {
        const notice = describeMappingChange(removed, { connection: 'failed', reconnectError: 'token expired' })
        expect(notice.tone).toBe('warning')
        expect(notice.title).toBe("Mapping removed, but Bridge couldn't reconnect")
        expect(notice.description).toBe('Bridge keeps its previous connection to staging for now. token expired')
    })
})

describe('connectionOfStoredMapping', () => {
    it('reads the connection only from the failure that kept the mapping', () => {
        const body = { error: 'KUBECONFIG_UPDATE_FAILED', message: 'm', connection: 'failed', reconnectError: 'r' }
        expect(connectionOfStoredMapping(new ApiError('m', 500, 'KUBECONFIG_UPDATE_FAILED', body))).toEqual({ connection: 'failed', reconnectError: 'r' })
        expect(connectionOfStoredMapping(new ApiError('m', 500, 'MAPPING_FAILED', { error: 'MAPPING_FAILED' }))).toBeUndefined()
        expect(connectionOfStoredMapping(new Error('m'))).toBeUndefined()
    })
})
