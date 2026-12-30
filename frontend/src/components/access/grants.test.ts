import { describe, expect, it } from 'vitest'
import {
    expiryLabel,
    formatAge,
    formatSpan,
    grantExpiry,
    kubeconfigFilename,
    MASK,
    maskKubeconfig,
    normalizeGrantName,
    parseGrantTime,
    resourcesFor,
    validateGrantName,
} from './grants'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

describe('parseGrantTime', () => {
    it('reads the created-at label, which has dashes where a timestamp has colons', () => {
        expect(parseGrantTime('2026-12-25T06-51-05Z')).toBe(Date.UTC(2026, 11, 25, 6, 51, 5))
    })

    it('reads RFC 3339 with an offset, as Go writes the expiry', () => {
        expect(parseGrantTime('2026-12-25T15:04:05+07:00')).toBe(Date.UTC(2026, 11, 25, 8, 4, 5))
    })

    it('rejects what Go would not parse, even if Date would', () => {
        expect(parseGrantTime('2026-12-25')).toBeNull()
        expect(parseGrantTime('Dec 25, 2026')).toBeNull()
        expect(parseGrantTime('')).toBeNull()
        expect(parseGrantTime(undefined)).toBeNull()
    })
})

describe('grantExpiry', () => {
    const now = Date.UTC(2026, 11, 25, 12, 0, 0)
    const at = (offset: number) => ({ expiresAt: new Date(now + offset).toISOString() })

    it('treats a grant without an expiry as permanent', () => {
        expect(grantExpiry({}, now)).toEqual({ state: 'permanent' })
        expect(grantExpiry({ expiresAt: '' }, now)).toEqual({ state: 'permanent' })
    })

    it('draws the line for "expiring soon" at 24 hours', () => {
        expect(grantExpiry(at(24 * HOUR + MINUTE), now).state).toBe('active')
        expect(grantExpiry(at(24 * HOUR), now).state).toBe('expiring')
        expect(grantExpiry(at(MINUTE), now).state).toBe('expiring')
    })

    it('is expired from the moment of expiry, as the backend is', () => {
        expect(grantExpiry(at(0), now).state).toBe('expired')
        expect(grantExpiry(at(-3 * DAY), now).state).toBe('expired')
    })

    it('does not guess at an expiry it cannot read', () => {
        expect(grantExpiry({ expiresAt: 'tomorrow' }, now)).toEqual({ state: 'unreadable', raw: 'tomorrow' })
    })

    it('says the state in words', () => {
        expect(expiryLabel(grantExpiry(at(6 * DAY - HOUR), now))).toBe('Active · 5d 23h left')
        expect(expiryLabel(grantExpiry(at(45 * MINUTE), now))).toBe('Expiring soon · 45m left')
        expect(expiryLabel(grantExpiry(at(-3 * DAY), now))).toBe('Expired · 3d ago')
        expect(expiryLabel(grantExpiry({}, now))).toBe('Active · no expiry')
    })
})

describe('formatSpan and formatAge', () => {
    it('uses two units at most and nothing finer than a minute', () => {
        expect(formatSpan(30_000)).toBe('<1m')
        expect(formatSpan(59 * MINUTE)).toBe('59m')
        expect(formatSpan(HOUR)).toBe('1h')
        expect(formatSpan(26 * HOUR + 5 * MINUTE)).toBe('1d 2h')
        expect(formatSpan(400 * DAY)).toBe('1y 35d')
        expect(formatSpan(-90 * MINUTE)).toBe('1h 30m')
    })

    it('formats ages like the API does', () => {
        expect(formatAge(200 * DAY)).toBe('200d')
        expect(formatAge(3 * HOUR + 5)).toBe('3h')
        expect(formatAge(10)).toBe('<1m')
        expect(formatAge(-5 * MINUTE)).toBe('<1m')
    })
})

describe('grant names', () => {
    it('accepts names the backend leaves unchanged', () => {
        expect(validateGrantName('frontend-dev')).toBeNull()
        expect(validateGrantName('a')).toBeNull()
        expect(validateGrantName('a'.repeat(63))).toBeNull()
    })

    it('explains what is wrong with the others', () => {
        expect(validateGrantName('')).toMatch(/Enter a name/)
        expect(validateGrantName('a'.repeat(64))).toMatch(/at most 63/)
        expect(validateGrantName('-dev')).toMatch(/Start and end/)
        expect(validateGrantName('dev-')).toMatch(/Start and end/)
        expect(validateGrantName('dév')).toMatch(/lowercase letters/)
        expect(validateGrantName('team.dev')).toMatch(/lowercase letters/)
    })

    it('applies the rewrites the backend would make, keeping the length', () => {
        expect(normalizeGrantName('Front End_Dev')).toBe('front-end-dev')
        expect(normalizeGrantName('Front End_Dev')).toHaveLength('Front End_Dev'.length)
    })
})

describe('resourcesFor', () => {
    it('lists each resource once, in a stable order', () => {
        expect(resourcesFor(new Set(['secrets', 'pods', 'deployments']))).toEqual(['pods', 'deployments', 'replicasets', 'secrets'])
        expect(resourcesFor(new Set())).toEqual([])
    })
})

describe('maskKubeconfig', () => {
    const token = 'eyJhbGciOiJSUzI1NiIsImtpZCI6IngifQ.eyJzdWIiOiJzeXN0ZW06c2VydmljZWFjY291bnQifQ.c2lnbmF0dXJlLWJ5dGVz'
    // The shape handlers/access.go produces (sigs.k8s.io/yaml sorts the keys).
    const kubeconfig = [
        'apiVersion: v1',
        'clusters:',
        '- cluster:',
        '    certificate-authority-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t',
        '    server: https://10.0.0.1:6443',
        '  name: cluster',
        'contexts:',
        '- context:',
        '    cluster: cluster',
        '    namespace: payments',
        '    user: alice',
        '  name: alice@cluster',
        'current-context: alice@cluster',
        'kind: Config',
        'users:',
        '- name: alice',
        '  user:',
        `    token: ${token}`,
        '',
    ].join('\n')

    it('hides the token and keeps everything else readable', () => {
        const masked = maskKubeconfig(kubeconfig)
        expect(masked).not.toBeNull()
        expect(masked).not.toContain(token)
        expect(masked).toContain(`    token: ${MASK}`)
        expect(masked).toContain('server: https://10.0.0.1:6443')
        expect(masked).toContain('namespace: payments')
        expect(masked).toContain('certificate-authority-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t')
    })

    it('hides a value that continues on the following lines', () => {
        const masked = maskKubeconfig('users:\n- name: a\n  user:\n    token: |\n      first-part\n      second-part\n    username: a\n')
        expect(masked).not.toContain('first-part')
        expect(masked).not.toContain('second-part')
        expect(masked).toContain('    username: a')
    })

    it('hides a token that is the first key of a list item without hiding its siblings', () => {
        const masked = maskKubeconfig('users:\n- token: abc123\n  name: a\n')
        expect(masked).not.toContain('abc123')
        expect(masked).toContain('  name: a')
    })

    it('hides credentials in flow and JSON style', () => {
        expect(maskKubeconfig('users: [{name: a, user: {token: abc123}}]')).not.toContain('abc123')
        expect(maskKubeconfig('{"users":[{"name":"a","user":{"token":"abc123","client-key-data":"S0VZ"}}]}')).not.toMatch(/abc123|S0VZ/)
    })

    it('hides anything shaped like a service account token, whatever its key', () => {
        expect(maskKubeconfig(`something-else: ${token}`)).toBe(`something-else: ${MASK}`)
    })

    it('hides passwords and client keys', () => {
        const masked = maskKubeconfig('user:\n  password: hunter2\n  client-key-data: S0VZ\n  username: a\n')
        expect(masked).not.toMatch(/hunter2|S0VZ/)
        expect(masked).toContain('username: a')
    })

    it('returns nothing rather than text it found no credential in', () => {
        expect(maskKubeconfig('apiVersion: v1\nkind: Config\n')).toBeNull()
        expect(maskKubeconfig('')).toBeNull()
    })
})

describe('kubeconfigFilename', () => {
    it('names the file after the grant', () => {
        expect(kubeconfigFilename('frontend-dev')).toBe('kubeconfig-frontend-dev.yaml')
        expect(kubeconfigFilename('../etc/x')).toBe('kubeconfig-..-etc-x.yaml')
        expect(kubeconfigFilename('')).toBe('kubeconfig-access.yaml')
    })
})
