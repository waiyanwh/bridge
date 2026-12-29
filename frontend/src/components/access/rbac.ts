import type { PolicyRule } from '@/api'

/*
 * Reading RBAC rules and binding subjects as the list endpoints return them. Everything here is
 * pure, and the per-role work is cached by object, so sorting and searching thousands of roles
 * never walks their rules twice.
 */

const WILDCARD = '*'
const CORE_GROUP = ''
const READ_VERBS = ['get', 'list', 'watch']

export const RULE_NOUN = { one: 'rule', other: 'rules' }
export const SUBJECT_NOUN = { one: 'subject', other: 'subjects' }

/** How one value of a rule is shown. `literal` is false for words that stand in for `""` and `*`. */
export interface RuleValue {
    text: string
    title: string
    literal: boolean
}

export function describeApiGroup(group: string): RuleValue {
    if (group === CORE_GROUP) return { text: 'core', title: 'The core API group ("")', literal: false }
    if (group === WILDCARD) return { text: 'all', title: 'Every API group (*)', literal: false }
    return { text: group, title: group, literal: true }
}

export function describeResource(resource: string): RuleValue {
    if (resource === WILDCARD) return { text: 'all', title: 'Every resource (*)', literal: false }
    return { text: resource, title: resource, literal: true }
}

export function describeVerb(verb: string): RuleValue {
    if (verb === WILDCARD) return { text: 'all', title: 'Every verb (*)', literal: false }
    return { text: verb, title: verb, literal: true }
}

/**
 * A rule without resources is about non-resource URLs (`/healthz`, `/metrics`). The list API
 * leaves those paths out, so all that is known is that the rule exists and which verbs it allows.
 */
export function isNonResourceRule(rule: PolicyRule): boolean {
    return (rule.resources?.length ?? 0) === 0
}

function has(values: string[] | null | undefined, ...wanted: string[]): boolean {
    return Boolean(values?.some((value) => wanted.includes(value)))
}

function allowsEverythingIn(rule: PolicyRule): boolean {
    return has(rule.verbs, WILDCARD) && has(rule.resources, WILDCARD)
}

function allowsReadingSecrets(rule: PolicyRule): boolean {
    return (
        has(rule.verbs, WILDCARD, ...READ_VERBS) &&
        has(rule.resources, WILDCARD, 'secrets') &&
        has(rule.apiGroups, WILDCARD, CORE_GROUP)
    )
}

export type RoleMarker = 'full-access' | 'wildcard' | 'reads-secrets'

export const ROLE_MARKER_LABEL: Record<RoleMarker, string> = {
    'full-access': 'Full access',
    wildcard: 'Wildcard rule',
    'reads-secrets': 'Reads secrets',
}

export const ROLE_MARKER_DETAIL: Record<RoleMarker, string> = {
    'full-access': 'A rule allows every verb on every resource in every API group, secrets included.',
    wildcard: 'A rule allows every verb on every resource of the API groups it names.',
    'reads-secrets': 'A rule allows get, list or watch on secrets, each of which returns their values.',
}

export interface RoleSummary {
    /** What deserves attention, most serious first. `full-access` stands alone: it includes the others. */
    markers: RoleMarker[]
    /** 0 for full access, rising to 3 for a role with nothing to flag. */
    rank: number
    /** Lower-case words a search should match in addition to the role's name. */
    markerText: string
}

interface RoleLike {
    rules: PolicyRule[] | null | undefined
}

const summaries = new WeakMap<object, RoleSummary>()

/** What a role's rules add up to. Cached per role object: lists keep unchanged objects across refreshes. */
export function summarizeRole(role: RoleLike): RoleSummary {
    const cached = summaries.get(role)
    if (cached) return cached

    let fullAccess = false
    let wildcard = false
    let readsSecrets = false
    for (const rule of role.rules ?? []) {
        if (allowsEverythingIn(rule)) {
            if (has(rule.apiGroups, WILDCARD)) fullAccess = true
            else wildcard = true
        }
        if (allowsReadingSecrets(rule)) readsSecrets = true
    }

    const markers: RoleMarker[] = fullAccess
        ? ['full-access']
        : [...(wildcard ? (['wildcard'] as const) : []), ...(readsSecrets ? (['reads-secrets'] as const) : [])]
    // Full access reads secrets too, so a search for "secrets" must find it.
    const searchable: RoleMarker[] = fullAccess ? ['full-access', 'reads-secrets'] : markers
    const summary: RoleSummary = {
        markers,
        rank: fullAccess ? 0 : wildcard ? 1 : readsSecrets ? 2 : 3,
        markerText: searchable.map((marker) => ROLE_MARKER_LABEL[marker].toLowerCase()).join(' '),
    }
    summaries.set(role, summary)
    return summary
}

export interface BindingSubject {
    /** `User`, `Group` or `ServiceAccount`; empty when the API sent something unexpected. */
    kind: string
    name: string
}

/**
 * Splits the `Kind:Name` string the API sends. The split is at the FIRST colon: kinds never
 * contain one, names often do (`system:serviceaccounts:kube-system`).
 */
export function parseSubject(value: string): BindingSubject {
    const index = value.indexOf(':')
    if (index < 0) return { kind: '', name: value }
    return { kind: value.slice(0, index), name: value.slice(index + 1) }
}

const SUBJECT_KIND_LABEL: Record<string, string> = {
    ServiceAccount: 'Service account',
    User: 'User',
    Group: 'Group',
}

export function subjectKindLabel(kind: string): string {
    return SUBJECT_KIND_LABEL[kind] ?? (kind || 'Unknown kind')
}

/** Built-in roles and bindings that Kubernetes itself creates and maintains. */
export const SYSTEM_PREFIX = 'system:'

export function isSystemName(name: string): boolean {
    return name.startsWith(SYSTEM_PREFIX)
}
