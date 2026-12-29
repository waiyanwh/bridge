import type { LucideIcon } from 'lucide-react'
import { NamespacePicker } from '@/components/layout'
import { EmptyState } from '@/components/ui/state'

interface ChooseNamespaceProps {
    icon: LucideIcon
    /** What cannot be listed across namespaces, in the plural: "config maps". */
    what: string
}

/**
 * Stands in for the table while "all namespaces" is selected on a page whose API lists one
 * namespace at a time. Saying so beats showing one namespace's rows under an "all namespaces"
 * heading, which reads as "the other namespaces have none".
 */
export function ChooseNamespace({ icon, what }: ChooseNamespaceProps) {
    return (
        <div className="rounded-lg border bg-surface">
            <EmptyState
                icon={icon}
                title={`Choose a namespace to list its ${what}`}
                description={`Bridge reads ${what} one namespace at a time, so it cannot list them across all namespaces.`}
                action={<NamespacePicker />}
            />
        </div>
    )
}
