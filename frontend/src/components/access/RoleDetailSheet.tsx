import { Shield, ShieldPlus } from 'lucide-react'
import type { ClusterRoleInfo } from '@/api'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { formatCount } from '@/lib/format'
import { ROLE_MARKER_DETAIL, ROLE_MARKER_LABEL, RULE_NOUN, summarizeRole } from './rbac'
import { RoleMarkers } from './roleColumns'
import { RuleList } from './RuleList'

interface RoleDetailSheetProps {
    /** A role, or a cluster role (which has no namespace). */
    role: (ClusterRoleInfo & { namespace?: string }) | null
    /** True for a cluster role: the sheet then never mentions a namespace. */
    clusterScoped?: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The role has left the list. */
    isGone?: boolean
}

/** What a role or cluster role allows, rule by rule. */
export function RoleDetailSheet({ role, clusterScoped = false, open, onOpenChange, isGone = false }: RoleDetailSheetProps) {
    if (!role) return null
    const namespace = clusterScoped ? undefined : role.namespace
    const rules = role.rules ?? []
    const { markers } = summarizeRole(role)

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind={clusterScoped ? 'Cluster role' : 'Role'}
            icon={clusterScoped ? ShieldPlus : Shield}
            name={role.name}
            namespace={namespace}
            status={markers.length > 0 ? <RoleMarkers role={role} wrap /> : undefined}
            yaml={{ resourceType: clusterScoped ? 'clusterroles' : 'roles' }}
            isGone={isGone}
        >
            <SheetSections>
                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Applies to">
                            {clusterScoped
                                ? 'The whole cluster, or one namespace when a role binding refers to it'
                                : <>Namespace <span className="font-mono text-[0.8125rem]">{role.namespace}</span></>}
                        </DetailItem>
                        <DetailItem label="Rules">{formatCount(rules.length, RULE_NOUN)}</DetailItem>
                        <DetailItem label="Age">{role.age}</DetailItem>
                    </DetailList>
                </DetailSection>

                {markers.length > 0 ? (
                    <DetailSection title="Sensitive access">
                        <ul className="space-y-1.5 text-sm">
                            {markers.map((marker) => (
                                <li key={marker} className="[overflow-wrap:anywhere]">
                                    <span className="font-medium">{ROLE_MARKER_LABEL[marker]}.</span>{' '}
                                    <span className="text-muted-foreground">{ROLE_MARKER_DETAIL[marker]}</span>
                                </li>
                            ))}
                        </ul>
                    </DetailSection>
                ) : null}

                <DetailSection title="Rules">
                    <RuleList key={`${namespace ?? ''}/${role.name}`} rules={rules} />
                    {rules.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                            A rule that is limited to named objects (<span className="font-mono">resourceNames</span>) is
                            listed here without that limit. Edit YAML shows the exact rule.
                        </p>
                    ) : null}
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
