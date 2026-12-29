import { useState } from 'react'
import { Link2, Waypoints } from 'lucide-react'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { InlineAlert } from '@/components/ui/state'
import { StatusBadge } from '@/components/ui/status-badge'
import { formatCount } from '@/lib/format'
import { NO_SUBJECTS_LABEL, ROLE_MISSING_LABEL, type BindingRow } from './bindings'
import { SUBJECT_NOUN, subjectKindLabel, type BindingSubject } from './rbac'

/** Subjects rendered at first; a binding to a whole organisation can list thousands. */
const INITIAL_SUBJECTS = 100

function SubjectList({ subjects }: { subjects: BindingSubject[] }) {
    const [showAll, setShowAll] = useState(false)
    const visible = showAll ? subjects : subjects.slice(0, INITIAL_SUBJECTS)
    return (
        <div className="space-y-2">
            <ul className="divide-y rounded-md border bg-surface">
                {visible.map((subject, index) => (
                    <li key={`${subject.kind}:${subject.name}:${index}`} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-baseline gap-x-3 px-3 py-2">
                        <span className="text-xs text-muted-foreground">{subjectKindLabel(subject.kind)}</span>
                        <span className="min-w-0 font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{subject.name}</span>
                    </li>
                ))}
            </ul>
            {visible.length < subjects.length ? (
                <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                    Show all {formatCount(subjects.length, SUBJECT_NOUN)}
                </Button>
            ) : null}
        </div>
    )
}

interface BindingDetailSheetProps {
    binding: BindingRow | null
    /** True for a cluster role binding: the sheet then never mentions a namespace. */
    clusterScoped?: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The binding has left the list. */
    isGone?: boolean
}

/** Who a role binding or cluster role binding gives which role to. */
export function BindingDetailSheet({ binding, clusterScoped = false, open, onOpenChange, isGone = false }: BindingDetailSheetProps) {
    if (!binding) return null
    const namespace = clusterScoped ? undefined : binding.namespace
    const { subjects } = binding
    const roleMissing = binding.roleState === 'missing'
    const refersToClusterRole = binding.roleKind === 'ClusterRole'
    const hasServiceAccount = subjects.some((subject) => subject.kind === 'ServiceAccount')

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind={clusterScoped ? 'Cluster role binding' : 'Role binding'}
            icon={clusterScoped ? Waypoints : Link2}
            name={binding.name}
            namespace={namespace}
            status={roleMissing || subjects.length === 0 ? (
                <span className="flex flex-wrap gap-1.5">
                    {roleMissing ? <StatusBadge tone="warning" label={ROLE_MISSING_LABEL} /> : null}
                    {subjects.length === 0 ? <StatusBadge tone="warning" label={NO_SUBJECTS_LABEL} /> : null}
                </span>
            ) : undefined}
            yaml={{ resourceType: clusterScoped ? 'clusterrolebindings' : 'rolebindings' }}
            isGone={isGone}
        >
            <SheetSections>
                <DetailSection title="Role">
                    <DetailList>
                        <DetailItem label="Kind">{refersToClusterRole ? 'Cluster role' : binding.roleKind === 'Role' ? 'Role' : binding.roleKind}</DetailItem>
                        <DetailItem label="Name" mono>{binding.roleRef}</DetailItem>
                        <DetailItem label="Applies to">
                            {namespace
                                ? <>Namespace <span className="font-mono text-[0.8125rem]">{namespace}</span></>
                                : 'The whole cluster'}
                        </DetailItem>
                        <DetailItem label="Age">{binding.age}</DetailItem>
                    </DetailList>
                    {roleMissing ? (
                        <InlineAlert tone="warning">
                            Bridge found no {refersToClusterRole ? 'cluster role' : 'role'} named{' '}
                            <span className="font-mono text-[0.8125rem]">{binding.roleRef}</span>
                            {refersToClusterRole || !namespace ? '' : <> in namespace <span className="font-mono text-[0.8125rem]">{namespace}</span></>}.
                            Until one exists, this binding grants nothing.
                        </InlineAlert>
                    ) : null}
                </DetailSection>

                <DetailSection
                    title="Subjects"
                    action={subjects.length > 0 ? (
                        <span className="text-xs tabular-nums text-muted-foreground">{formatCount(subjects.length, SUBJECT_NOUN)}</span>
                    ) : undefined}
                >
                    {subjects.length === 0 ? (
                        <InlineAlert tone="warning">
                            This binding has no subjects, so nobody gets the role through it.
                        </InlineAlert>
                    ) : (
                        <SubjectList key={`${namespace ?? ''}/${binding.name}`} subjects={subjects} />
                    )}
                    {hasServiceAccount ? (
                        <p className="text-xs text-muted-foreground">
                            A service account is identified by its name and its namespace. The list does not include the
                            namespace; Edit YAML shows it.
                        </p>
                    ) : null}
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
