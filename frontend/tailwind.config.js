import animate from "tailwindcss-animate"

/** @type {import('tailwindcss').Config} */
export default {
    darkMode: ["class"],
    content: [
        "./index.html",
        "./src/**/*.{js,ts,jsx,tsx}",
    ],
    future: {
        // Touch devices fire :hover on tap and leave it stuck; only style hover where a real pointer exists.
        hoverOnlyWhenSupported: true,
    },
    theme: {
        container: {
            center: true,
            padding: "2rem",
            screens: {
                "2xl": "1400px",
            },
        },
        // Motion curves for the whole app. There is deliberately no ease-in: it makes UI feel slow to respond.
        transitionTimingFunction: {
            DEFAULT: "cubic-bezier(0.23, 1, 0.32, 1)",
            linear: "linear",
            out: "cubic-bezier(0.23, 1, 0.32, 1)",
            "in-out": "cubic-bezier(0.77, 0, 0.175, 1)",
            drawer: "cubic-bezier(0.32, 0.72, 0, 1)",
        },
        extend: {
            fontFamily: {
                sans: ['ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
                mono: ['ui-monospace', '"SFMono-Regular"', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
            },
            colors: {
                surface: {
                    DEFAULT: "hsl(var(--surface))",
                    raised: "hsl(var(--surface-raised))",
                },
                status: {
                    success: "hsl(var(--status-success))",
                    warning: "hsl(var(--status-warning))",
                    danger: "hsl(var(--status-danger))",
                    info: "hsl(var(--status-info))",
                    neutral: "hsl(var(--status-neutral))",
                },
                series: {
                    1: "hsl(var(--series-1))",
                    2: "hsl(var(--series-2))",
                    3: "hsl(var(--series-3))",
                    4: "hsl(var(--series-4))",
                    5: "hsl(var(--series-5))",
                    6: "hsl(var(--series-6))",
                },
                border: "hsl(var(--border))",
                input: "hsl(var(--input))",
                ring: "hsl(var(--ring))",
                background: "hsl(var(--background))",
                foreground: "hsl(var(--foreground))",
                primary: {
                    DEFAULT: "hsl(var(--primary))",
                    foreground: "hsl(var(--primary-foreground))",
                },
                secondary: {
                    DEFAULT: "hsl(var(--secondary))",
                    foreground: "hsl(var(--secondary-foreground))",
                },
                destructive: {
                    DEFAULT: "hsl(var(--destructive))",
                    foreground: "hsl(var(--destructive-foreground))",
                },
                muted: {
                    DEFAULT: "hsl(var(--muted))",
                    foreground: "hsl(var(--muted-foreground))",
                },
                accent: {
                    DEFAULT: "hsl(var(--accent))",
                    foreground: "hsl(var(--accent-foreground))",
                },
                popover: {
                    DEFAULT: "hsl(var(--popover))",
                    foreground: "hsl(var(--popover-foreground))",
                },
                card: {
                    DEFAULT: "hsl(var(--card))",
                    foreground: "hsl(var(--card-foreground))",
                },
            },
            borderRadius: {
                lg: "var(--radius)",
                md: "calc(var(--radius) - 2px)",
                sm: "calc(var(--radius) - 4px)",
            },
            spacing: {
                // Fixed chrome sizes, shared by the shell so content never shifts when it loads.
                sidebar: "15rem",
                rail: "3.5rem",
                topbar: "3.25rem",
            },
        },
    },
    plugins: [animate],
}
