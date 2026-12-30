import { SquareStack } from 'lucide-react'
import type { StorageClassInfo } from '@/api'
import { ResourceSheet, SheetSections } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { expansionLabel } from './storageClassColumns'
import { BINDING_MODE_MEANING, CLASS_RECLAIM_MEANING, explained, Hint, NO_PROVISIONER } from './terms'

interface StorageClassDetailSheetProps {
    storageClass: StorageClassInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The storage class has left the list. */
    isGone?: boolean
}

export function StorageClassDetailSheet({ storageClass, open, onOpenChange, isGone = false }: StorageClassDetailSheetProps) {
    if (!storageClass) return null

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Storage class"
            icon={SquareStack}
            name={storageClass.name}
            status={storageClass.isDefault ? <Badge variant="info">Default</Badge> : undefined}
            yaml={{ resourceType: 'storageclasses' }}
            isGone={isGone}
        >
            <SheetSections>
                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Default class">
                            {storageClass.isDefault ? 'Yes' : 'No'}
                            <Hint>
                                {storageClass.isDefault
                                    ? 'Claims that name no storage class get this one.'
                                    : 'Only claims that name this class use it.'}
                            </Hint>
                        </DetailItem>
                        <DetailItem label="Provisioner">
                            {storageClass.provisioner ? (
                                <>
                                    <span className="font-mono text-[0.8125rem]">{storageClass.provisioner}</span>
                                    {storageClass.provisioner === NO_PROVISIONER ? (
                                        <Hint>Volumes are not created on demand. Someone has to create them ahead of time.</Hint>
                                    ) : null}
                                </>
                            ) : null}
                        </DetailItem>
                        <DetailItem label="Reclaim policy">{explained(storageClass.reclaimPolicy, CLASS_RECLAIM_MEANING)}</DetailItem>
                        <DetailItem label="Volume binding">{explained(storageClass.volumeBinding, BINDING_MODE_MEANING)}</DetailItem>
                        <DetailItem label="Volume expansion">
                            {expansionLabel(storageClass)}
                            <Hint>
                                {storageClass.allowExpansion
                                    ? 'A claim can be grown by raising its requested size.'
                                    : 'The size of a claim cannot be changed after it is created.'}
                            </Hint>
                        </DetailItem>
                        <DetailItem label="Age">{storageClass.age}</DetailItem>
                    </DetailList>
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}
