import { useState } from 'react'
import { Plus } from 'lucide-react'
import { AddSessionDialog } from '@/components/aws/AddSessionDialog'
import { HowItWorks } from '@/components/aws/HowItWorks'
import { mappingsOf, sessionsOf } from '@/components/aws/model'
import { RoleMappingsPanel } from '@/components/aws/RoleMappingsPanel'
import { SessionsPanel } from '@/components/aws/SessionsPanel'
import { Button } from '@/components/ui/button'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useBridgeContextMappings, useBridgeSessions } from '@/hooks'

type Tab = 'sessions' | 'mappings'

export function CloudAccountsPage() {
    const sessionsQuery = useBridgeSessions()
    const mappingsQuery = useBridgeContextMappings()
    const [tab, setTab] = useState<Tab>('sessions')
    const [addOpen, setAddOpen] = useState(false)

    return (
        <div>
            <PageHeader
                title="AWS SSO"
                description="Sign in to AWS IAM Identity Center and choose the role Bridge uses to reach each EKS cluster."
                actions={
                    <>
                        <RefreshButton onRefresh={() => Promise.all([sessionsQuery.refetch(), mappingsQuery.refetch()])} />
                        <Button size="sm" onClick={() => setAddOpen(true)}>
                            <Plus className="h-4 w-4" aria-hidden="true" />
                            Add session
                        </Button>
                    </>
                }
            />

            <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
                <TabsList>
                    <TabsTrigger value="sessions">
                        Sessions
                        <TabCount count={sessionsQuery.data ? sessionsOf(sessionsQuery.data).length : undefined} />
                    </TabsTrigger>
                    <TabsTrigger value="mappings">
                        Role mappings
                        <TabCount count={mappingsQuery.data ? mappingsOf(mappingsQuery.data).length : undefined} />
                    </TabsTrigger>
                </TabsList>
                <TabsContent value="sessions" className="mt-4">
                    <SessionsPanel onAddSession={() => setAddOpen(true)} />
                </TabsContent>
                <TabsContent value="mappings" className="mt-4">
                    <RoleMappingsPanel onShowSessions={() => setTab('sessions')} />
                </TabsContent>
            </Tabs>

            <HowItWorks />

            <AddSessionDialog open={addOpen} onOpenChange={setAddOpen} sessions={sessionsOf(sessionsQuery.data)} sessionsKnown={sessionsQuery.data !== undefined} />
        </div>
    )
}

/** The count beside a tab label. It keeps its width while loading, so the tabs do not move when the number arrives. */
function TabCount({ count }: { count: number | undefined }) {
    return (
        <span className="min-w-[1ch] text-xs tabular-nums text-muted-foreground" aria-hidden={count === undefined}>
            {count ?? ''}
        </span>
    )
}
