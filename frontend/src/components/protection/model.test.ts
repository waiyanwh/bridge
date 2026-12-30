import { describe, expect, it } from 'vitest'
import { confirmsContext, describeProtection, minutesLeft, untilNextMinute } from './model'

const NOW = Date.parse('2026-01-01T10:00:00Z')
const inSeconds = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()

describe('minutesLeft', () => {
    it('rounds up, so the last minute still counts', () => {
        expect(minutesLeft(inSeconds(15 * 60), NOW)).toBe(15)
        expect(minutesLeft(inSeconds(14 * 60 + 1), NOW)).toBe(15)
        expect(minutesLeft(inSeconds(1), NOW)).toBe(1)
    })

    it('is 0 when the time is over, missing or unreadable', () => {
        expect(minutesLeft(inSeconds(0), NOW)).toBe(0)
        expect(minutesLeft(inSeconds(-5), NOW)).toBe(0)
        expect(minutesLeft(undefined, NOW)).toBe(0)
        expect(minutesLeft('soon', NOW)).toBe(0)
    })

    it('changes when untilNextMinute says so', () => {
        const until = inSeconds(90)
        const wait = untilNextMinute(until, NOW)
        expect(wait).toBe(30_000)
        expect(minutesLeft(until, NOW + wait - 1)).toBe(2)
        expect(minutesLeft(until, NOW + wait)).toBe(1)
    })
})

describe('describeProtection', () => {
    const byDefault = { protected: true, protectedBy: 'default' } as const

    it('names the part of the name that counts', () => {
        expect(describeProtection('shop-PRODUCTION-1', byDefault)).toBe('Protected · name contains prod')
        expect(describeProtection('eu-prd-1', byDefault)).toBe('Protected · name contains prd')
    })

    it('says when it was the user, whatever the name', () => {
        expect(describeProtection('production', { protected: true, protectedBy: 'user' })).toBe('Protected · set by you')
        expect(describeProtection('production', { protected: false, protectedBy: null })).toBe('Not protected')
    })

    it('does not claim a match for a name without one', () => {
        expect(describeProtection('staging', byDefault)).toBe('Protected · your settings could not be read')
        expect(describeProtection('sprdlx', byDefault)).toBe('Protected · your settings could not be read')
    })

    it('adds the time left', () => {
        expect(describeProtection('prod', byDefault, 12)).toBe('Protected · name contains prod · unlocked for 12 min')
    })
})

describe('confirmsContext', () => {
    const arn = 'arn:aws:eks:eu-west-1:000000000000:cluster/shop-prod'

    it('takes the short name or the full one', () => {
        expect(confirmsContext(' shop-prod ', arn, 'shop-prod')).toBe(true)
        expect(confirmsContext(arn, arn, 'shop-prod')).toBe(true)
    })

    it('takes nothing else', () => {
        expect(confirmsContext('', '', '')).toBe(false)
        expect(confirmsContext('shop', arn, 'shop-prod')).toBe(false)
        expect(confirmsContext('Shop-Prod', arn, 'shop-prod')).toBe(false)
    })
})
