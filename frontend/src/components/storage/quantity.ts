/*
 * Kubernetes quantities (`10Gi`, `500Mi`, `1.5G`, `1e9`) as numbers, so that sizes sort by
 * amount and not as text, where `10Gi` would come before `2Gi` and after `100Mi`.
 */

const SUFFIX_FACTOR: Record<string, number> = {
    // Powers of two.
    Ki: 2 ** 10,
    Mi: 2 ** 20,
    Gi: 2 ** 30,
    Ti: 2 ** 40,
    Pi: 2 ** 50,
    Ei: 2 ** 60,
    // Powers of ten.
    n: 1e-9,
    u: 1e-6,
    m: 1e-3,
    k: 1e3,
    M: 1e6,
    G: 1e9,
    T: 1e12,
    P: 1e15,
    E: 1e18,
}

// A number, then either an exponent (`e3`, `E-2`) or a suffix. `E` alone is the exa suffix; the
// exponent is tried first, so `1E3` reads as 1000 the way Kubernetes reads it.
const QUANTITY = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:([eE][+-]?\d+)|(Ki|Mi|Gi|Ti|Pi|Ei|[numkMGTPE]))?$/

/** The amount in base units (bytes, for storage), or `null` when the text is not a quantity. */
export function parseQuantity(text: string | undefined | null): number | null {
    if (!text) return null
    const match = QUANTITY.exec(text.trim())
    if (!match) return null
    const [, digits, exponent, suffix] = match
    const value = exponent ? Number(digits + exponent) : Number(digits) * (suffix ? SUFFIX_FACTOR[suffix] : 1)
    return Number.isFinite(value) ? value : null
}

/** Ascending comparator for quantities. Text that is not a quantity sorts first rather than throwing. */
export function compareQuantity(a: string | undefined | null, b: string | undefined | null): number {
    const left = parseQuantity(a)
    const right = parseQuantity(b)
    if (left === null || right === null) return left === right ? 0 : left === null ? -1 : 1
    return left - right
}
