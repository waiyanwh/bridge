import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DataTable, type Column } from './data-table'

const columns: Column<{ name: string; node: string }>[] = [
    { key: 'name', header: 'Name', primary: true },
    { key: 'node', header: 'Node', hideBelow: 'xl' },
]

let width = 0

beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
    })
    // The window is wide throughout: only the table's own width may decide.
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
})
afterEach(cleanup)

function renderAt(tableWidth: number) {
    width = tableWidth
    render(<DataTable data={[{ name: 'web', node: 'node-1' }]} columns={columns} keyExtractor={(row) => row.name} />)
}

describe('DataTable', () => {
    it('is a stack of cards when the table itself is narrow', () => {
        renderAt(478)
        expect(screen.queryByRole('table')).toBeNull()
        expect(screen.getByText('node-1')).toBeTruthy()
    })

    it('is a table from 560px, and shows its last columns from 1120px', () => {
        renderAt(560)
        expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Name'])
        cleanup()
        renderAt(1142)
        expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Name', 'Node'])
    })
})
