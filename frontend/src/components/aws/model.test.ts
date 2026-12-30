import { describe, expect, it } from 'vitest'
import type { BridgeContextMapping, BridgeSession } from '@/api'
import { formatDateTime } from '@/lib/format'
import { REGION_PATTERN, SESSION_NAME_PATTERN, clusterNames, describeSession, eksClusterOf, formatSpan, normaliseStartUrl, parseHttpUrl, parseTime, renewalHint, sessionFileName } from './model'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const MINUTE = 60_000
const at = (offset: number) => new Date(NOW + offset).toISOString()
const session = (over: Partial<BridgeSession>): BridgeSession => ({ name: 'corp', startUrl: 'https://corp.awsapps.com/start', region: 'us-east-1', isLoggedIn: true, ...over })

describe('describeSession', () => {
    it('shows when a sign-in ends, in words and as a date', () => {
        const tokenExpiry = at(7 * 60 * MINUTE + MINUTE)
        expect(describeSession(session({ tokenExpiry }), NOW, NOW)).toEqual({
            state: 'signed-in', tone: 'success', label: 'Signed in', detail: `Sign-in ends in 7 hours (${formatDateTime(tokenExpiry)})`,
        })
        expect(describeSession(session({ tokenExpiry: at(20 * MINUTE) }), NOW, NOW).state).toBe('expiring')
    })

    it('reports an expired sign-in', () => {
        const status = describeSession(session({ isLoggedIn: false, tokenExpiry: at(-3 * 60 * MINUTE) }), NOW, NOW)
        expect(status).toMatchObject({ state: 'expired', tone: 'danger' })
        expect(status.detail).toMatch(/^Ended 3 hours ago \(.+\)$/)
    })

    it('expires on the clock, without waiting for the next answer', () => {
        const expiring = session({ tokenExpiry: at(-MINUTE) })
        expect(describeSession(expiring, NOW, NOW - 2 * MINUTE).state).toBe('expired')
        // The expiry had passed before Bridge said "signed in": it belongs to an earlier sign-in.
        expect(describeSession(expiring, NOW, NOW)).toMatchObject({ state: 'signed-in', detail: '' })
    })

    it('copes with a session that never signed in', () => {
        expect(describeSession(session({ isLoggedIn: false }), NOW, NOW)).toMatchObject({ state: 'signed-out', detail: '' })
        expect(describeSession(session({ isLoggedIn: true }), NOW, NOW)).toMatchObject({ state: 'signed-in', detail: '' })
    })
})

describe('a sign-in that renews itself', () => {
    it('shows no end, whatever the access token says', () => {
        for (const tokenExpiry of [undefined, at(43 * MINUTE), at(-MINUTE), at(-9 * 60 * MINUTE)]) {
            // Checked before the token ran out: still not expired on the clock.
            expect(describeSession(session({ renewable: true, tokenExpiry }), NOW, NOW - 2 * MINUTE)).toEqual({
                state: 'signed-in', tone: 'success', label: 'Signed in', detail: 'Renews automatically',
            })
        }
    })

    it('does not guess when the session ended', () => {
        for (const tokenExpiry of [undefined, at(2 * MINUTE), at(-9 * 60 * MINUTE)]) {
            expect(describeSession(session({ isLoggedIn: false, sessionEnded: true, tokenExpiry }), NOW, NOW)).toEqual({
                state: 'expired', tone: 'danger', label: 'Sign-in expired', detail: 'The IAM Identity Center session ended',
            })
        }
    })

    it('is suggested for a working sign-in that does not renew itself', () => {
        const hint = (over: Partial<BridgeSession>) => renewalHint(session(over), describeSession(session(over), NOW, NOW))
        expect(hint({ tokenExpiry: at(43 * MINUTE) })).toMatch(/^Sign in once more/)
        expect(hint({ tokenExpiry: at(7 * 60 * MINUTE) })).toMatch(/^Sign in once more/)
        expect(hint({ renewable: true, tokenExpiry: at(43 * MINUTE) })).toBe('')
        expect(hint({ isLoggedIn: false, tokenExpiry: at(-MINUTE) })).toBe('')
        expect(hint({ isLoggedIn: false, sessionEnded: true })).toBe('')
    })
})

describe('time helpers', () => {
    it('rounds spans down to one unit', () => {
        expect(formatSpan(-5)).toBe('less than a minute')
        expect(formatSpan(MINUTE)).toBe('1 minute')
        expect(formatSpan(47 * 60 * MINUTE)).toBe('47 hours')
        expect(formatSpan(48 * 60 * MINUTE)).toBe('2 days')
    })

    it('has no time for missing, malformed and Go zero timestamps', () => {
        for (const value of [undefined, null, '', 'soon', '0001-01-01T00:00:00Z']) expect(parseTime(value)).toBeNull()
        expect(parseTime('2026-12-01T12:00:00Z')).toBe(NOW)
    })
})

describe('session details', () => {
    it('cleans the start URL and refuses anything but https', () => {
        expect(normaliseStartUrl(' https://corp.awsapps.com/start#/ ')).toBe('https://corp.awsapps.com/start')
        expect(normaliseStartUrl('http://corp.awsapps.com/start')).toBeNull()
        expect(normaliseStartUrl('corp.awsapps.com')).toBeNull()
        expect(parseHttpUrl('javascript:alert(1)')).toBeNull()
    })

    it('matches the backend file name and refuses names it cannot store', () => {
        expect(sessionFileName('My Company')).toBe(sessionFileName('my-company'))
        expect(SESSION_NAME_PATTERN.test('my/company')).toBe(false)
        expect(SESSION_NAME_PATTERN.test('a'.repeat(64))).toBe(false)
        expect(REGION_PATTERN.test('us-gov-west-1')).toBe(true)
        expect(REGION_PATTERN.test('Virginia')).toBe(false)
    })
})

describe('clusters', () => {
    const arn = 'arn:aws:eks:eu-west-1:111122223333:cluster/production'

    it('finds the EKS cluster in the context or cluster name', () => {
        const expected = { region: 'eu-west-1', accountId: '111122223333', name: 'production' }
        expect(eksClusterOf(arn)).toEqual(expected)
        expect(eksClusterOf('prod', arn)).toEqual(expected)
        expect(eksClusterOf('docker-desktop', 'docker-desktop')).toBeNull()
    })

    it('names the first clusters and counts the rest', () => {
        const mappings = [arn, 'b', 'c', 'd'].map((contextName) => ({ contextName, clusterName: '' }) as BridgeContextMapping)
        expect(clusterNames(mappings, 2)).toBe('production, b and 2 more')
        expect(clusterNames(mappings.slice(0, 2), 2)).toBe('production, b')
    })
})
