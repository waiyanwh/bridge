import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
    // Badges never wrap: a label that breaks across lines changes the height of its row.
    "inline-flex max-w-full items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium",
    {
        variants: {
            variant: {
                default: "border-transparent bg-primary text-primary-foreground",
                secondary: "border-transparent bg-secondary text-secondary-foreground",
                destructive: "border-transparent bg-destructive/12 text-status-danger",
                outline: "bg-transparent text-foreground",
                success: "border-status-success/25 bg-status-success/10 text-status-success",
                warning: "border-status-warning/25 bg-status-warning/10 text-status-warning",
                error: "border-status-danger/25 bg-status-danger/10 text-status-danger",
                info: "border-status-info/25 bg-status-info/10 text-status-info",
            },
        },
        defaultVariants: {
            variant: "default",
        },
    }
)

export interface BadgeProps
    extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> { }

const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
    ({ className, variant, ...props }, ref) => (
        <span ref={ref} className={cn(badgeVariants({ variant }), className)} {...props} />
    )
)
Badge.displayName = "Badge"

export { Badge, badgeVariants }
