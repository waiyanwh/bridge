import type { ReactNode } from 'react'

/** Takes the place of details that can no longer be loaded. The sheet itself says that the resource is gone. */
export function GoneNote({ children }: { children: ReactNode }) {
    return <p className="text-sm text-muted-foreground">{children}</p>
}
