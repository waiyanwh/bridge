/*
 * A small YAML writer for showing part of an object (its spec, its status) the way people who
 * work with Kubernetes read it. It only ever sees values that came out of JSON, and it quotes
 * anything a YAML parser could read as something other than the same string, so what is copied
 * from the page parses back to the same value.
 */

const RESERVED = /^(?:true|false|yes|no|on|off|null|y|n|~)$/i
/** Letters first, then nothing that has a meaning in YAML. Everything else is quoted. */
const PLAIN = /^[A-Za-z_/][A-Za-z0-9_ ./:@=+()-]*$/

function isPlain(text: string): boolean {
    return PLAIN.test(text)
        && !text.endsWith(' ')
        && !text.endsWith(':')
        && !text.includes(': ')
        && !RESERVED.test(text)
}

function hasControlCharacter(text: string): boolean {
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i)
        if ((code < 0x20 && code !== 0x0a) || code === 0x7f || (code >= 0x80 && code <= 0x9f) || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
            return true
        }
    }
    return false
}

/** A multi-line string that can be written as a literal block (`|`), line for line. */
function canBeBlock(text: string): boolean {
    return text.includes('\n')
        && !hasControlCharacter(text)
        && !/^[\s]/.test(text)
        && !/[ \t]\n/.test(text)
        && !/[ \t]$/.test(text)
}

function scalar(text: string): string {
    return isPlain(text) ? text : JSON.stringify(text)
}

function block(text: string, indent: string): string[] {
    const trailing = /\n*$/.exec(text)?.[0].length ?? 0
    const chomp = trailing === 0 ? '-' : trailing === 1 ? '' : '+'
    const body = trailing > 0 ? text.slice(0, -1) : text
    return [`|${chomp}`, ...body.split('\n').map((line) => (line === '' ? '' : `${indent}${line}`))]
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Lines of `value` at `indent`. The first line carries no indent: the caller places it. */
function lines(value: unknown, indent: string): string[] {
    if (value === null || value === undefined) return ['null']
    if (typeof value === 'string') return canBeBlock(value) ? block(value, indent) : [scalar(value)]
    if (typeof value === 'number' || typeof value === 'boolean') return [String(value)]

    if (Array.isArray(value)) {
        if (value.length === 0) return ['[]']
        return value.flatMap((item) => {
            const [first, ...rest] = lines(item, `${indent}  `)
            return [`${indent}- ${first}`, ...rest]
        }).map((line, index) => (index === 0 ? line.slice(indent.length) : line))
    }

    if (isRecord(value)) {
        const keys = Object.keys(value)
        if (keys.length === 0) return ['{}']
        return keys.flatMap((key) => {
            const child = value[key]
            const name = scalar(key)
            const nested = (Array.isArray(child) && child.length > 0) || (isRecord(child) && Object.keys(child).length > 0)
            if (nested) {
                const [first, ...rest] = lines(child, `${indent}  `)
                return [`${indent}${name}:`, `${indent}  ${first}`, ...rest]
            }
            const [first, ...rest] = lines(child, `${indent}  `)
            return [`${indent}${name}: ${first}`, ...rest]
        }).map((line, index) => (index === 0 ? line.slice(indent.length) : line))
    }

    return [JSON.stringify(String(value))]
}

/** `value` as YAML text, without a trailing newline. */
export function toYaml(value: unknown): string {
    // A literal block needs something to be indented under, which a bare string does not have.
    if (typeof value === 'string') return scalar(value)
    return lines(value, '').join('\n')
}
