import { CopyButton } from '@/components/ui/copy-button'

/** Full image references, one per line. They wrap rather than truncate: the tag or digest at the end is the part people look for. */
export function ImageList({ images }: { images: string[] | undefined }) {
    if (!images || images.length === 0) {
        return <p className="text-sm text-muted-foreground">None</p>
    }
    return (
        <ul className="divide-y rounded-md border bg-surface">
            {images.map((image, index) => (
                <li key={`${image}-${index}`} className="flex items-start justify-between gap-2 py-1.5 pl-3 pr-1.5">
                    <span className="min-w-0 py-1 font-mono text-xs [overflow-wrap:anywhere]">{image}</span>
                    <CopyButton value={image} label="Copy image reference" className="shrink-0" />
                </li>
            ))}
        </ul>
    )
}
