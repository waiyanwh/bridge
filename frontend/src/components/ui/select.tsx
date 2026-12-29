import * as React from "react"
import * as SelectPrimitives from "@radix-ui/react-select"
import { Check, ChevronDown } from "lucide-react"

import { cn } from "@/lib/utils"

const Select = SelectPrimitives.Root

const SelectGroup = SelectPrimitives.Group

const SelectValue = SelectPrimitives.Value

const SelectTrigger = React.forwardRef<
    React.ElementRef<typeof SelectPrimitives.Trigger>,
    React.ComponentPropsWithoutRef<typeof SelectPrimitives.Trigger>
>(({ className, children, ...props }, ref) => (
    <SelectPrimitives.Trigger
        ref={ref}
        className={cn(
            "flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-status-danger aria-[invalid=true]:focus-visible:ring-status-danger [&>span]:truncate",
            className
        )}
        {...props}
    >
        {children}
        <SelectPrimitives.Icon asChild>
            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </SelectPrimitives.Icon>
    </SelectPrimitives.Trigger>
))
SelectTrigger.displayName = SelectPrimitives.Trigger.displayName

const SelectContent = React.forwardRef<
    React.ElementRef<typeof SelectPrimitives.Content>,
    React.ComponentPropsWithoutRef<typeof SelectPrimitives.Content>
>(({ className, children, position = "popper", sideOffset = 4, ...props }, ref) => (
    <SelectPrimitives.Portal>
        <SelectPrimitives.Content
            ref={ref}
            className={cn(
                // Grows from the trigger. Radix unmounts a select as soon as it closes, so only the entrance animates.
                "motion-popover relative z-50 max-h-[min(24rem,var(--radix-select-content-available-height))] min-w-[8rem] origin-[--radix-select-content-transform-origin] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md",
                className
            )}
            position={position}
            sideOffset={sideOffset}
            {...props}
        >
            <SelectPrimitives.Viewport
                className={cn(
                    "p-1",
                    position === "popper" && "w-full min-w-[var(--radix-select-trigger-width)]"
                )}
            >
                {children}
            </SelectPrimitives.Viewport>
        </SelectPrimitives.Content>
    </SelectPrimitives.Portal>
))
SelectContent.displayName = SelectPrimitives.Content.displayName

const SelectLabel = React.forwardRef<
    React.ElementRef<typeof SelectPrimitives.Label>,
    React.ComponentPropsWithoutRef<typeof SelectPrimitives.Label>
>(({ className, ...props }, ref) => (
    <SelectPrimitives.Label
        ref={ref}
        className={cn("px-2 py-1.5 text-xs font-medium text-muted-foreground", className)}
        {...props}
    />
))
SelectLabel.displayName = SelectPrimitives.Label.displayName

const SelectItem = React.forwardRef<
    React.ElementRef<typeof SelectPrimitives.Item>,
    React.ComponentPropsWithoutRef<typeof SelectPrimitives.Item>
>(({ className, children, ...props }, ref) => (
    <SelectPrimitives.Item
        ref={ref}
        className={cn(
            "relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>span:last-child]:truncate",
            className
        )}
        {...props}
    >
        <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
            <SelectPrimitives.ItemIndicator>
                <Check className="h-4 w-4" />
            </SelectPrimitives.ItemIndicator>
        </span>
        <SelectPrimitives.ItemText>{children}</SelectPrimitives.ItemText>
    </SelectPrimitives.Item>
))
SelectItem.displayName = SelectPrimitives.Item.displayName

const SelectSeparator = React.forwardRef<
    React.ElementRef<typeof SelectPrimitives.Separator>,
    React.ComponentPropsWithoutRef<typeof SelectPrimitives.Separator>
>(({ className, ...props }, ref) => (
    <SelectPrimitives.Separator
        ref={ref}
        className={cn("-mx-1 my-1 h-px bg-muted", className)}
        {...props}
    />
))
SelectSeparator.displayName = SelectPrimitives.Separator.displayName

export {
    Select,
    SelectGroup,
    SelectValue,
    SelectTrigger,
    SelectContent,
    SelectLabel,
    SelectItem,
    SelectSeparator,
}
