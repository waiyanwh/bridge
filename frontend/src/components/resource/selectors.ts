import type { LabelSelectorInfo } from '@/api'

/**
 * The conditions of a label selector, labels first and sorted by key: `app=web`, `tier In [api, web]`,
 * `canary Exists`. All of them have to match. An empty result means the selector matches everything.
 */
export function selectorTerms(selector: LabelSelectorInfo | undefined | null): string[] {
    const labels = Object.entries(selector?.matchLabels ?? {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${value}`)
    const expressions = (selector?.matchExpressions ?? []).map(({ key, operator, values }) =>
        (values?.length ? `${key} ${operator} [${values.join(', ')}]` : `${key} ${operator}`))
    return [...labels, ...expressions]
}
