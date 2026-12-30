import { useState } from 'react'
import type { PolicyRule } from '@/api'
import { Button } from '@/components/ui/button'
import { formatCount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { describeApiGroup, describeResource, describeVerb, isNonResourceRule, RULE_NOUN, type RuleValue } from './rbac'

/** Rules rendered at first. Built-in roles have a few dozen; a generated one can have far more. */
const INITIAL_RULES = 50

function Values({ values, describe }: { values: string[] | null | undefined; describe: (value: string) => RuleValue }) {
    if (!values || values.length === 0) return <span className="text-muted-foreground">None</span>
    return (
        <ul className="flex flex-wrap gap-1">
            {values.map((value, index) => {
                const shown = describe(value)
                return (
                    <li
                        key={`${value}-${index}`}
                        title={shown.title}
                        className={cn(
                            'max-w-full truncate rounded-md border bg-muted/50 px-1.5 py-0.5',
                            // Words that stand in for "" and * are set apart from literal names.
                            shown.literal ? 'font-mono' : 'font-medium',
                        )}
                    >
                        {shown.text}
                    </li>
                )
            })}
        </ul>
    )
}

function Rule({ rule }: { rule: PolicyRule }) {
    return (
        <li className="px-3 py-2.5">
            <dl className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-xs">
                {isNonResourceRule(rule) ? (
                    <>
                        <dt className="text-muted-foreground">Applies to</dt>
                        <dd className="min-w-0 [overflow-wrap:anywhere]">
                            Non-resource URLs such as <span className="font-mono">/healthz</span>. The paths are only in the YAML.
                        </dd>
                    </>
                ) : (
                    <>
                        <dt className="text-muted-foreground">Resources</dt>
                        <dd className="min-w-0"><Values values={rule.resources} describe={describeResource} /></dd>
                        <dt className="text-muted-foreground">API groups</dt>
                        <dd className="min-w-0"><Values values={rule.apiGroups} describe={describeApiGroup} /></dd>
                    </>
                )}
                <dt className="text-muted-foreground">Verbs</dt>
                <dd className="min-w-0"><Values values={rule.verbs} describe={describeVerb} /></dd>
            </dl>
        </li>
    )
}

interface RuleListProps {
    rules: PolicyRule[] | null | undefined
    /** Shown when there are no rules. */
    emptyLabel?: string
}

/**
 * RBAC rules, one block per rule: which resources, in which API groups, with which verbs. The
 * core group `""` reads "core" and `*` reads "all". Mount it with a `key` per role, so a long
 * list that was expanded does not stay expanded for the next role.
 */
export function RuleList({ rules, emptyLabel = 'No rules. This role grants nothing.' }: RuleListProps) {
    const [showAll, setShowAll] = useState(false)
    const all = rules ?? []
    if (all.length === 0) return <p className="text-sm text-muted-foreground">{emptyLabel}</p>

    const visible = showAll ? all : all.slice(0, INITIAL_RULES)
    return (
        <div className="space-y-2">
            <ol className="divide-y rounded-md border bg-surface">
                {visible.map((rule, index) => <Rule key={index} rule={rule} />)}
            </ol>
            {visible.length < all.length ? (
                <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                    Show all {formatCount(all.length, RULE_NOUN)}
                </Button>
            ) : null}
        </div>
    )
}
