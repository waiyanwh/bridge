/**
 * Reads a design token (an `H S% L%` triplet such as `--background`) from the document and
 * returns it as a hex colour, for libraries that draw to a canvas and cannot use CSS variables.
 */
export function tokenToHex(token: string, fallback = '#000000'): string {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim()
    const match = raw.match(/^([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%$/)
    if (!match) return fallback
    return hslToHex(Number(match[1]), Number(match[2]), Number(match[3]))
}

export function hslToHex(hue: number, saturation: number, lightness: number): string {
    const s = saturation / 100
    const l = lightness / 100
    const chroma = s * Math.min(l, 1 - l)
    const channel = (n: number) => {
        const k = (n + hue / 30) % 12
        const value = l - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))
        return Math.round(value * 255).toString(16).padStart(2, '0')
    }
    return `#${channel(0)}${channel(8)}${channel(4)}`
}
