import { StrictMode, type ReactNode } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import { useNamespaceStore } from '@/store'
import { useUrlDetailSelection } from './useDetailSelection'

const cluster = vi.hoisted(() => ({ context: 'prod' }))
const warning = vi.hoisted(() => vi.fn())
vi.mock('@/context/ClusterContext', () => ({ useActiveContext: () => cluster.context }))
vi.mock('@/components/ui/toast', () => ({ toast: { warning } }))
// The real store writes to localStorage.
vi.mock('@/store', () => ({ useNamespaceStore: create(() => ({ namespaceByContext: {} })) }))

interface Item { key: string; replicas: number }
const API: Item = { key: 'payments/api', replicas: 1 }
const WEB: Item = { key: 'payments/web', replicas: 1 }
const keyOf = (item: Item) => item.key
const chooseNamespace = (context: string, namespace: string) => useNamespaceStore.setState({ namespaceByContext: { [context]: namespace } })

/** The hook on `entry`, in a history that starts on another page. */
function setup(entry: string, initial: Item[] | undefined, param?: string) {
    const wrapper = ({ children }: { children: ReactNode }) => (
        <StrictMode><MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }} initialEntries={['/helm', entry]} initialIndex={1}>{children}</MemoryRouter></StrictMode>
    )
    const { result, rerender, unmount } = renderHook(({ items }) => {
        const { pathname, search } = useLocation()
        return { selection: useUrlDetailSelection(items, keyOf, param), url: pathname + search, go: useNavigate() }
    }, { wrapper, initialProps: { items: initial } })
    return {
        selection: () => result.current.selection,
        url: () => result.current.url,
        go: (delta: number) => act(() => result.current.go(delta)),
        list: (items: Item[]) => rerender({ items }),
        unmount,
    }
}

beforeEach(() => {
    cluster.context = 'prod'
    chooseNamespace('prod', 'payments')
})
afterEach(cleanup)

describe('useUrlDetailSelection', () => {
    it('opens with a new history entry and closes by going back', async () => {
        const { selection, url, go } = setup('/pods', [API, WEB])
        act(() => selection().select(API))
        expect(url()).toBe('/pods?open=payments/api')
        expect(selection()).toMatchObject({ open: true, item: API, selectedKey: 'payments/api' })

        // Escape twice in a row must not leave the page.
        act(() => {
            selection().setOpen(false)
            selection().setOpen(false)
        })
        await waitFor(() => expect(url()).toBe('/pods'))
        // The item stays for the closing animation.
        expect(selection()).toMatchObject({ open: false, item: API, selectedKey: null })

        go(1)
        expect(selection().open).toBe(true)
        go(-1)
        expect(selection().open).toBe(false)
    })

    it('adds one entry for a double click', () => {
        const { selection, url, go } = setup('/pods', [API])
        act(() => {
            selection().select(API)
            selection().select(API)
        })
        go(-1)
        expect(url()).toBe('/pods')
    })

    it('opens a link once the list has loaded, and closes it in place', () => {
        const { selection, url, go, list } = setup('/pods?group=x&open=payments/api', undefined)
        expect(selection()).toMatchObject({ open: false, item: null })
        list([API])
        expect(selection()).toMatchObject({ open: true, item: API })
        act(() => selection().setOpen(false))
        expect(url()).toBe('/pods?group=x')
        go(-1)
        expect(url()).toBe('/helm')
    })

    it('says so when the object of a link does not exist', () => {
        const { selection, url } = setup('/pods?open=payments/gone', [API])
        expect(url()).toBe('/pods')
        expect(selection().open).toBe(false)
        expect(warning).toHaveBeenCalled()
    })

    it('follows the list, and keeps the last known state of an object that disappears', () => {
        const { selection, list } = setup('/pods', [API])
        act(() => selection().select(API))
        const scaled = { ...API, replicas: 3 }
        list([scaled])
        expect(selection()).toMatchObject({ item: scaled, isGone: false })
        list([WEB])
        expect(selection()).toMatchObject({ open: true, item: scaled, isGone: true })
    })

    it('drops a selection made in another namespace or cluster', () => {
        const first = setup('/pods', [API])
        act(() => first.selection().select(API))
        act(() => chooseNamespace('prod', 'default'))
        expect(first.url()).toBe('/pods')
        expect(first.selection().open).toBe(false)
        first.unmount()

        const second = setup('/pods?open=payments/api', [API])
        expect(second.selection().open).toBe(true)
        cluster.context = 'staging'
        second.list([API])
        expect(second.url()).toBe('/pods')
        expect(warning).not.toHaveBeenCalled()
    })

    it('ignores the namespace picker on cluster-wide pages', () => {
        const { selection } = setup('/nodes', [API])
        act(() => selection().select(API))
        act(() => chooseNamespace('prod', 'default'))
        expect(selection().open).toBe(true)
    })

    it('uses its own parameter for a sheet over a sheet', async () => {
        const { selection, url } = setup('/nodes?open=node-1', [API], 'pod')
        act(() => selection().select(API))
        expect(url()).toBe('/nodes?open=node-1&pod=payments/api')
        act(() => selection().setOpen(false))
        await waitFor(() => expect(url()).toBe('/nodes?open=node-1'))
    })
})
