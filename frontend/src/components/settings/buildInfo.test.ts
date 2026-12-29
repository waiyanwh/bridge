import { describe, expect, it } from 'vitest'
import { formatDateTime } from '@/lib/format'
import { formatBuildTime, formatPlatform, releaseVersion } from './buildInfo'

describe('build information', () => {
    it('reads both build stamps as the same moment in UTC', () => {
        const expected = formatDateTime('2026-12-01T09:30:00Z')
        expect(formatBuildTime('2026-12-01_09:30:00')).toBe(expected)
        expect(formatBuildTime('2026-12-01T09:30:00Z')).toBe(expected)
    })

    it('has no build time or version for a development build', () => {
        expect(formatBuildTime('')).toBe('')
        expect(formatBuildTime('unknown')).toBe('')
        expect(releaseVersion('dev')).toBe('')
        expect(releaseVersion('v1.2.0')).toBe('v1.2.0')
    })

    it('names the platform', () => {
        expect(formatPlatform('darwin', 'arm64')).toBe('macOS · arm64')
        expect(formatPlatform('freebsd', '')).toBe('freebsd')
    })
})
