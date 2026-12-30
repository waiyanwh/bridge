import { formatDateTime } from '@/lib/format'

const PLATFORM: Record<string, string> = { darwin: 'macOS', linux: 'Linux', windows: 'Windows' }

/**
 * Build time in the reader's time zone, or `''` when the build did not record one (`unknown`, or nothing).
 * `make build` stamps `2026-12-01_09:30:00` (UTC); release builds stamp an ISO date.
 */
export function formatBuildTime(buildTime: string): string {
    if (buildTime === '' || buildTime === 'unknown') return ''
    const match = /^(\d{4}-\d{2}-\d{2})_(\d{2}:\d{2}:\d{2})$/.exec(buildTime)
    return formatDateTime(match ? `${match[1]}T${match[2]}Z` : buildTime) || buildTime
}

/** The release version, or `''` for a binary built without one (it reports "dev"). */
export function releaseVersion(version: string): string {
    return version === 'dev' ? '' : version
}

/** `darwin`, `arm64` → "macOS · arm64". */
export function formatPlatform(platform: string, arch: string): string {
    return [PLATFORM[platform] ?? platform, arch].filter(Boolean).join(' · ')
}
