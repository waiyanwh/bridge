const encoder = new TextEncoder()

/** Size of a value as Kubernetes stores it: UTF-8 bytes, not characters. */
export function byteLength(value: string): number {
    return encoder.encode(value).length
}

const UNITS = ['KiB', 'MiB', 'GiB', 'TiB', 'PiB']

/** `412` → `412 B`, `12000` → `11.7 KiB`. Binary units, as Kubernetes quantities use them. */
export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return ''
    if (bytes < 1024) return `${bytes} B`
    let value = bytes / 1024
    let unit = 0
    while (value >= 1024 && unit < UNITS.length - 1) {
        value /= 1024
        unit += 1
    }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${UNITS[unit]}`
}

/** Keys in a human order: `file2` before `file10`. */
export function sortedKeys(keys: string[] | null | undefined): string[] {
    return [...(keys ?? [])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}
