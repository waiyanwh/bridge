import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ReferencedBy } from './ReferencedBy'

afterEach(cleanup)

const text = (element: React.ReactElement) => render(element).container.textContent ?? ''

describe('ReferencedBy', () => {
    it('names what was checked when nothing was found', () => {
        const shown = text(<ReferencedBy references={[]} unchecked={[]} what="secret" />)
        expect(shown).toContain('found nothing that uses this secret')
        expect(shown).toContain('deployments, stateful sets, daemon sets, cron jobs, ingresses, service accounts and pods')
        expect(shown).not.toContain('Could not check')
    })

    it('does not claim to have checked what it could not', () => {
        const shown = text(<ReferencedBy references={[]} unchecked={['Pod', 'CronJob']} what="config map" />)
        expect(shown).toContain('Could not check: cron jobs and pods.')
        expect(shown).toContain('It checked the deployments, stateful sets and daemon sets of')
    })

    it('draws no conclusion when nothing could be checked', () => {
        const unchecked = ['Pod', 'Deployment', 'StatefulSet', 'DaemonSet', 'CronJob']
        expect(text(<ReferencedBy references={[]} unchecked={unchecked} what="config map" />)).not.toContain('found nothing')
    })

    it('says so beside what it did find', () => {
        const shown = text(<ReferencedBy references={[{ kind: 'Ingress', name: 'web', namespace: 'shop' }]} unchecked={['Pod']} what="secret" />)
        expect(shown).toContain('Could not check: pods.')
        expect(shown).toContain('Ingressweb')
    })
})
