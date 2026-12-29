import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, CLIENT_NOT_READY, CLUSTER_UNAUTHORIZED, isCredentialError } from '@/api'
import { ErrorState, StaleNotice } from './state'

const EKS = 'arn:aws:eks:eu-west-1:111122223333:cluster/prod'
const active = vi.hoisted(() => ({ context: '', cluster: '' }))
vi.mock('@/context/ClusterContext', () => ({ useCluster: () => active, useActiveContext: () => active.context }))
// The route table loads every page.
vi.mock('@/routes', () => ({ CLOUD_ACCOUNTS_PATH: '/cloud-accounts' }))

afterEach(cleanup)

const rejected = new ApiError('Your cluster credentials were rejected.', 401, CLUSTER_UNAUTHORIZED)
const link = () => screen.queryByRole('link', { name: 'Sign in again' })

function show(context: string, error: unknown) {
    Object.assign(active, { context, cluster: context })
    render(
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <ErrorState title="Couldn't load pods" error={error} />
        </MemoryRouter>,
    )
}

describe('sign in again', () => {
    it('is offered for rejected and expired credentials of an EKS cluster', () => {
        show(EKS, rejected)
        expect(link()?.getAttribute('href')).toBe('/cloud-accounts')
        cleanup()
        show(EKS, new ApiError('SSO session expired', 503, CLIENT_NOT_READY))
        expect(link()).not.toBeNull()
    })

    it('is not offered for other failures', () => {
        show(EKS, new ApiError('timeout', 500, 'KUBERNETES_ERROR'))
        expect(link()).toBeNull()
        expect(isCredentialError(new Error('timeout'))).toBe(false)
    })

    it('names the kubeconfig for a cluster outside AWS', () => {
        show('kind-dev', rejected)
        expect(link()).toBeNull()
        expect(screen.getByText(/credentials in your kubeconfig/)).toBeTruthy()
    })

    it('is offered above stale data too', () => {
        Object.assign(active, { context: EKS, cluster: EKS })
        render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <StaleNotice error={rejected}>Showing the last data.</StaleNotice>
            </MemoryRouter>,
        )
        expect(link()).not.toBeNull()
    })
})
