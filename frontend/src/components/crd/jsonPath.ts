/*
 * The part of JSONPath that CRD printer columns use, as kubectl writes it:
 *   .spec.replicas            .metadata.annotations.example\.com/owner     ['some key']
 *   .status.conditions[0].reason        .items[-1]        .ports[*].port
 *   .status.conditions[?(@.type=="Ready")].status         [?(@.enabled)]
 * Anything else (recursive descent, slices, unions, scripts) compiles to a path that finds nothing,
 * which the table shows as a missing value instead of a wrong one.
 */

type Literal = string | number | boolean | null

type Step =
    | { kind: 'child'; name: string }
    | { kind: 'index'; index: number }
    | { kind: 'wildcard' }
    | { kind: 'filter'; path: Step[]; operator: '==' | '!=' | 'exists'; value: Literal }

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseLiteral(text: string): Literal | undefined {
    const quoted = /^(['"])(.*)\1$/.exec(text)
    if (quoted) return quoted[2]
    if (text === 'true') return true
    if (text === 'false') return false
    if (text === 'null') return null
    if (text !== '' && !Number.isNaN(Number(text))) return Number(text)
    return undefined
}

function parseBracket(content: string): Step | null {
    const inner = content.trim()
    if (inner === '*') return { kind: 'wildcard' }
    if (/^-?\d+$/.test(inner)) return { kind: 'index', index: Number(inner) }

    const quoted = /^(['"])(.*)\1$/.exec(inner)
    if (quoted) return { kind: 'child', name: quoted[2] }

    const filter = /^\?\(\s*@(.*?)\s*(?:(==|!=)\s*(.+?))?\s*\)$/.exec(inner)
    if (filter) {
        const path = parseSteps(filter[1])
        if (!path) return null
        if (!filter[2]) return { kind: 'filter', path, operator: 'exists', value: null }
        const value = parseLiteral(filter[3])
        if (value === undefined) return null
        return { kind: 'filter', path, operator: filter[2] as '==' | '!=', value }
    }
    return null
}

/** Index of the `]` that closes the `[` at `start`, skipping quoted text. */
function closingBracket(path: string, start: number): number {
    let quote = ''
    for (let i = start + 1; i < path.length; i += 1) {
        const char = path[i]
        if (quote) {
            if (char === quote) quote = ''
        } else if (char === '"' || char === "'") {
            quote = char
        } else if (char === ']') {
            return i
        }
    }
    return -1
}

function parseSteps(path: string): Step[] | null {
    const steps: Step[] = []
    let i = 0
    while (i < path.length) {
        const char = path[i]
        if (char === '.') {
            if (path[i + 1] === '.') return null
            let name = ''
            i += 1
            while (i < path.length && path[i] !== '.' && path[i] !== '[') {
                // `\.` is a literal dot inside a name.
                if (path[i] === '\\' && i + 1 < path.length) i += 1
                name += path[i]
                i += 1
            }
            if (name === '*') steps.push({ kind: 'wildcard' })
            else if (name !== '') steps.push({ kind: 'child', name })
        } else if (char === '[') {
            const end = closingBracket(path, i)
            if (end === -1) return null
            const step = parseBracket(path.slice(i + 1, end))
            if (!step) return null
            steps.push(step)
            i = end + 1
        } else {
            return null
        }
    }
    return steps
}

function matches(step: Extract<Step, { kind: 'filter' }>, candidate: unknown): boolean {
    const found = walk(step.path, [candidate]).filter((value) => value !== undefined && value !== null)
    if (step.operator === 'exists') return found.some((value) => value !== false)
    const equal = found.some((value) =>
        typeof step.value === 'string' ? String(value) === step.value : value === step.value)
    return step.operator === '==' ? equal : found.length > 0 && !equal
}

function walk(steps: Step[], roots: unknown[]): unknown[] {
    let current = roots
    for (const step of steps) {
        const next: unknown[] = []
        for (const value of current) {
            if (step.kind === 'child') {
                if (isRecord(value) && Object.prototype.hasOwnProperty.call(value, step.name)) next.push(value[step.name])
            } else if (step.kind === 'index') {
                if (Array.isArray(value)) {
                    const index = step.index < 0 ? value.length + step.index : step.index
                    if (index >= 0 && index < value.length) next.push(value[index])
                }
            } else if (step.kind === 'wildcard') {
                if (Array.isArray(value)) next.push(...value)
                else if (isRecord(value)) next.push(...Object.values(value))
            } else if (Array.isArray(value)) {
                next.push(...value.filter((candidate) => matches(step, candidate)))
            }
        }
        current = next
        if (current.length === 0) break
    }
    return current
}

/**
 * Compiles a printer column's JSONPath once. The returned function gives every value the path
 * finds in an object, in document order; a path this module does not understand finds nothing.
 */
export function compileJsonPath(path: string): (root: unknown) => unknown[] {
    let source = path.trim()
    if (source.startsWith('{') && source.endsWith('}')) source = source.slice(1, -1).trim()
    if (source.startsWith('$')) source = source.slice(1)
    const steps = parseSteps(source)
    if (!steps) return () => []
    return (root) => walk(steps, [root]).filter((value) => value !== undefined)
}
