/*
 * Ranking for the command palette. cmdk matches loosely (any letters, in order) and never reorders
 * groups, so on its own "secret" preselects Overview and Enter opens the wrong page.
 */

export interface PaletteEntry {
    /** What the row is called on screen. */
    label: string
    /** Other text it can be found by: description, keywords, full identifiers. */
    text?: string
}

/** How well an entry answers the query; 0 means it does not contain every word of it. */
export function matchScore({ label, text = '' }: PaletteEntry, query: string): number {
    const needle = query.trim().toLowerCase()
    if (!needle) return 1
    const name = label.toLowerCase()
    const startsWord = (value: string) => value.split(/[^a-z0-9]+/).some((word) => word.startsWith(needle))
    if (name === needle) return 6
    if (name.startsWith(needle)) return 5
    if (startsWord(name)) return 4
    // Before a match inside the name: "log" means the logs of a pod, not Topology.
    if (startsWord(text.toLowerCase())) return 3
    if (name.includes(needle)) return 2
    const haystack = `${name} ${text.toLowerCase()}`
    return needle.split(/\s+/).every((word) => haystack.includes(word)) ? 1 : 0
}

/**
 * Keeps the entries that contain the query and puts the group with the best one first. When nothing
 * contains it, every group is returned unchanged, which leaves cmdk's loose matching to forgive a typo.
 */
export function rankGroups<E extends PaletteEntry, G extends { entries: E[] }>(groups: G[], query: string): G[] {
    if (!query.trim()) return groups
    const ranked = groups
        .map((group) => {
            const scored = group.entries
                .map((entry) => ({ entry, score: matchScore(entry, query) }))
                .filter(({ score }) => score > 0)
                .sort((a, b) => b.score - a.score)
            return { group: { ...group, entries: scored.map(({ entry }) => entry) }, best: scored[0]?.score ?? 0 }
        })
        .filter(({ best }) => best > 0)
        .sort((a, b) => b.best - a.best)
    return ranked.length > 0 ? ranked.map(({ group }) => group) : groups
}
