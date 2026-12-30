import { describe, expect, it } from 'vitest'
import { matchScore, rankGroups } from './paletteSearch'

const groups = [
    { heading: 'Overview', entries: [{ label: 'Overview', text: 'Cluster health and activity' }] },
    { heading: 'Workloads', entries: [{ label: 'DaemonSets', text: 'One pod per node' }] },
    { heading: 'Configuration', entries: [{ label: 'ConfigMaps' }, { label: 'Secrets', text: 'Sensitive configuration' }] },
    { heading: 'Cluster', entries: [{ label: 'Nodes', text: 'Cluster compute capacity' }] },
]

describe('matchScore', () => {
    it('prefers the name over the description', () => {
        expect(matchScore({ label: 'Nodes' }, 'node')).toBeGreaterThan(matchScore({ label: 'DaemonSets', text: 'One pod per node' }, 'node'))
    })

    it('prefers a keyword over letters in the middle of a name', () => {
        expect(matchScore({ label: 'Pods', text: 'logs' }, 'log')).toBeGreaterThan(matchScore({ label: 'Topology' }, 'log'))
    })

    it('does not match letters that are merely in order', () => {
        expect(matchScore({ label: 'Overview', text: 'Cluster health and activity' }, 'secret')).toBe(0)
    })

    it('matches words in any order', () => {
        expect(matchScore({ label: 'Nodes', text: 'Cluster compute capacity' }, 'capacity nodes')).toBe(1)
    })
})

describe('rankGroups', () => {
    it('puts the group with the best match first and drops the rest', () => {
        const ranked = rankGroups(groups, 'node')
        expect(ranked.map((group) => group.heading)).toEqual(['Cluster', 'Workloads'])
    })

    it('puts the best entry of a group first', () => {
        expect(rankGroups(groups, 'secrets')[0].entries[0].label).toBe('Secrets')
    })

    it('keeps everything in place without a query, and when nothing contains it', () => {
        expect(rankGroups(groups, ' ')).toBe(groups)
        expect(rankGroups(groups, 'scrts')).toBe(groups)
    })
})
