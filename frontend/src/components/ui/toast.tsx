import { Toaster as Sonner, toast } from 'sonner'
import { useTheme } from '@/context/ThemeContext'

type ToasterProps = React.ComponentProps<typeof Sonner>

function Toaster({ ...props }: ToasterProps) {
    const { resolvedTheme } = useTheme()

    return (
        <Sonner
            theme={resolvedTheme}
            className="toaster group"
            toastOptions={{
                classNames: {
                    // An open dialog turns pointer events off for everything outside it; a toast's button must still work.
                    toast:
                        'group toast pointer-events-auto group-[.toaster]:bg-surface-raised group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg',
                    title: '[overflow-wrap:anywhere]',
                    description: 'group-[.toast]:text-muted-foreground [overflow-wrap:anywhere]',
                    actionButton:
                        'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
                    cancelButton:
                        'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
                },
            }}
            {...props}
        />
    )
}

export { Toaster, toast }
