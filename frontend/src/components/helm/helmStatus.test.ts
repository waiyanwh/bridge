import { describe, expect, it } from 'vitest'
import { hasNoValues, helmStatusLabel, releaseTone, revisionTone } from './helmStatus'

describe('Helm status', () => {
    it.each([
        ['deployed', 'Deployed', 'success'],
        ['failed', 'Failed', 'danger'],
        ['pending-upgrade', 'Pending upgrade', 'warning'],
        ['uninstalling', 'Uninstalling', 'warning'],
        ['', 'Unknown', 'neutral'],
        ['something-new', 'something-new', 'neutral'],
    ])('reads %j as %s', (status, label, tone) => {
        expect(helmStatusLabel(status)).toBe(label)
        expect(releaseTone(status)).toBe(tone)
    })

    it('does not warn about superseded revisions in a history', () => {
        expect(revisionTone('superseded')).toBe('neutral')
        expect(revisionTone('failed')).toBe('danger')
    })
})

describe('hasNoValues', () => {
    it('recognises every way YAML says there is nothing', () => {
        for (const yaml of ['null\n', '{}\n', '', undefined, null]) expect(hasNoValues(yaml)).toBe(true)
        expect(hasNoValues('replicas: 0\n')).toBe(false)
    })
})
