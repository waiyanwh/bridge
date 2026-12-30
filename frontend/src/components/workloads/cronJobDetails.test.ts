import { describe, expect, it } from 'vitest'
import type { CronJobInfo } from '@/api'
import { historyText, missingTimeZoneText } from './cronJobDetails'

const cronJob = (overrides: Partial<CronJobInfo>): CronJobInfo => ({
    name: 'job', namespace: 'default', schedule: '@daily', lastScheduleTime: 'Never', suspend: false, active: 0, age: '1d', ...overrides,
})

describe('missingTimeZoneText', () => {
    it('does not call a zone inside the schedule missing', () => {
        expect(missingTimeZoneText('CRON_TZ=Asia/Singapore 0 9 * * 1')).toBe('Set inside the schedule.')
        expect(missingTimeZoneText('TZ=UTC 0 9 * * 1')).toBe('Set inside the schedule.')
        expect(missingTimeZoneText('0 9 * * 1')).toContain('Not set')
    })
})

describe('historyText', () => {
    it('keeps a limit of zero and leaves out what was not sent', () => {
        expect(historyText(cronJob({ successfulJobsHistoryLimit: 3, failedJobsHistoryLimit: 0 }))).toBe('3 successful, 0 failed')
        expect(historyText(cronJob({ failedJobsHistoryLimit: 1 }))).toBe('1 failed')
        expect(historyText(cronJob({}))).toBe('')
    })
})
