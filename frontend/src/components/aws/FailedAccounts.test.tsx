import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FailedAccounts } from './FailedAccounts'

afterEach(cleanup)

const accounts = (count: number, kept = 0) => Array.from({ length: count }, (_, i) => ({
    accountId: `00000000000${i}`, accountName: `account-${i}`, reason: 'AWS is limiting requests at the moment.', previousRolesKept: i < kept,
}))

describe('FailedAccounts', () => {
    it('shows nothing when every account was read', () => {
        expect(render(<FailedAccounts accounts={[]} />).container.innerHTML).toBe('')
    })

    it('names the account and the reason', () => {
        const text = render(<FailedAccounts accounts={accounts(1)} />).container.textContent
        expect(text).toContain('the roles of 1 account. It is missing from the list.')
        expect(text).toContain('account-0 (000000000000): AWS is limiting requests')
    })

    it('says when the previous roles were kept', () => {
        const one = render(<FailedAccounts accounts={accounts(1, 1)} />).container.textContent
        expect(one).toContain('Its roles are kept from the last successful sync.')
        expect(one).not.toContain('missing')
        const two = render(<FailedAccounts accounts={accounts(2, 2)} />).container.textContent
        expect(two).toContain('Their roles are kept from the last successful sync.')
    })

    it('tells kept and missing accounts apart', () => {
        const { container } = render(<FailedAccounts accounts={accounts(3, 1)} />)
        expect(container.textContent).toContain('The roles of 1 are kept from the last successful sync; the others are missing from the list.')
        const items = [...container.querySelectorAll('li')].map((item) => item.textContent)
        expect(items[0]).toContain('Previous roles kept.')
        expect(items[1]).toContain('Missing from the list.')
    })

    it('cuts a long list short', () => {
        const { container } = render(<FailedAccounts accounts={accounts(7)} />)
        expect(container.querySelectorAll('li')).toHaveLength(6)
        expect(container.textContent).toContain('and 2 more accounts')
    })
})
