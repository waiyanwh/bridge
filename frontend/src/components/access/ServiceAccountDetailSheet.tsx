import { UserRound } from 'lucide-react'
import type { ServiceAccountInfo } from '@/api'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { formatCount } from '@/lib/format'
import { SECRET_NOUN } from './serviceAccountColumns'

interface ServiceAccountDetailSheetProps {
    account: ServiceAccountInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The service account has left the list. */
    isGone?: boolean
}

export function ServiceAccountDetailSheet({ account, open, onOpenChange, isGone = false }: ServiceAccountDetailSheetProps) {
    if (!account) return null
    const secrets = account.secretsCount ?? 0

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Service account"
            icon={UserRound}
            name={account.name}
            namespace={account.namespace}
            yaml={{ resourceType: 'serviceaccounts' }}
            isGone={isGone}
        >
            <SheetSections>
                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Identity" mono>system:serviceaccount:{account.namespace}:{account.name}</DetailItem>
                        <DetailItem label="Secrets">{secrets === 0 ? 'None referenced' : `${formatCount(secrets, SECRET_NOUN)} referenced`}</DetailItem>
                        <DetailItem label="Age">{account.age}</DetailItem>
                    </DetailList>
                    <p className="text-xs text-muted-foreground">
                        Bridge receives only the number of secrets a service account references. Their names, and the
                        account's image pull secrets, are in Edit YAML; a service account never contains secret values.
                    </p>
                </DetailSection>

                <DetailSection title="Permissions">
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                        A service account can do what the roles bound to it allow. Search Role Bindings and Cluster Role
                        Bindings for <span className="font-mono text-[0.8125rem] text-foreground">{account.name}</span> to
                        see them.
                    </p>
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
