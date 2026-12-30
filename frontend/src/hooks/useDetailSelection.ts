import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { toast } from '@/components/ui/toast'
import { useActiveContext } from '@/context/ClusterContext'
import { matchRoute } from '@/routes'
import { useNamespaceStore } from '@/store'
import { DETAIL_PARAM, readOrigin, withOrigin, withParam } from './detailUrl'

export interface DetailSelection<T> {
    /** The item whose details are shown. It follows the list, so the sheet updates as the resource changes. */
    item: T | null
    open: boolean
    /** Key of the open item, for highlighting its row. Null while the sheet is closed. */
    selectedKey: string | null
    /** True when the open item has left the list: it was deleted, or replaced by a new pod. */
    isGone: boolean
    select: (item: T) => void
    setOpen: (open: boolean) => void
}

/**
 * State for "click a row, see its details". The selection is remembered by key and looked up in
 * the latest list on every render, instead of keeping the row object that was clicked: a copy
 * goes stale the moment the list refreshes, and the sheet would show old replica counts.
 *
 * For lists inside a page or another sheet. A page's own list uses {@link useUrlDetailSelection}.
 */
export function useDetailSelection<T>(items: T[] | undefined, getKey: (item: T) => string): DetailSelection<T> {
    const [selected, setSelected] = useState<{ key: string; snapshot: T } | null>(null)
    const [open, setOpen] = useState(false)

    const select = useCallback(
        (item: T) => {
            setSelected({ key: getKey(item), snapshot: item })
            setOpen(true)
        },
        [getKey],
    )

    const live = selected ? items?.find((item) => getKey(item) === selected.key) : undefined

    return {
        // After the item disappears, keep showing what was last known rather than emptying the sheet.
        item: selected ? live ?? selected.snapshot : null,
        open,
        selectedKey: open && selected ? selected.key : null,
        isGone: Boolean(open && selected && items !== undefined && live === undefined),
        select,
        setOpen,
    }
}

/**
 * `useDetailSelection` with the selection in the URL (`?open=payments/api`), for the list a page is
 * about. Opening adds a history entry, so Back closes the sheet; a reload or a shared link opens it
 * again once the list has loaded. A selection made in another cluster or namespace is dropped.
 *
 * Give a list inside such a sheet its own `param` if it should be in the URL too.
 */
export function useUrlDetailSelection<T>(
    items: T[] | undefined,
    getKey: (item: T) => string,
    param: string = DETAIL_PARAM,
): DetailSelection<T> {
    const { pathname, search, hash, state, key: entry } = useLocation()
    const navigate = useNavigate()
    const context = useActiveContext() ?? ''
    const chosenNamespace = useNamespaceStore((store) => store.namespaceByContext[context]) ?? ''
    // Only these pages follow the namespace picker.
    const isNamespaced = matchRoute(pathname)?.scope === 'namespaced'
    const namespace = isNamespaced ? chosenNamespace : ''

    const requested = new URLSearchParams(search).get(param)
    const origin = readOrigin(state)
    const isForeign = origin !== null && (origin.context !== context || origin.namespace !== namespace)
    const key = isForeign ? null : requested

    // What was last shown: for an object that disappears while open, and for the closing animation.
    const last = useRef<{ key: string; item: T } | null>(null)
    const live = key === null ? undefined : items?.find((item) => getKey(item) === key)
    useEffect(() => {
        if (key !== null && live !== undefined) last.current = { key, item: live }
    }, [key, live])
    const item = live ?? (key === null || last.current?.key === key ? last.current?.item : undefined) ?? null

    // A navigation takes a moment to arrive. Until then a second click or Escape must not start
    // another: going back twice would leave the page.
    const isNavigating = useRef(false)
    useEffect(() => {
        isNavigating.current = false
    }, [entry])

    const isMissing = key !== null && item === null && items !== undefined
    useEffect(() => {
        if (requested === null) return
        if (isForeign || isMissing) {
            if (isMissing) {
                // An event's key holds its whole message, which is no name to show.
                const name = requested.length > 100 ? 'The object in this link' : requested
                toast.warning("Couldn't open the details", {
                    id: `detail-${param}`,
                    description: `${name} no longer exists${isNamespaced ? ', or is not in the selected namespace' : ''}.`,
                })
            }
            navigate({ search: withParam(search, param, null), hash }, { replace: true, state })
        } else if (origin === null) {
            // Opened from a link: note where, so that switching away closes it like any other.
            navigate({ search, hash }, { replace: true, state: withOrigin(state, { context, namespace, pushed: null }) })
        }
    }, [requested, isForeign, isMissing, isNamespaced, origin, context, namespace, param, search, hash, state, navigate])

    const select = (next: T) => {
        if (isNavigating.current) return
        isNavigating.current = true
        const nextKey = getKey(next)
        last.current = { key: nextKey, item: next }
        const isSwap = key !== null
        navigate({ search: withParam(search, param, nextKey), hash }, {
            replace: isSwap,
            state: withOrigin(state, { context, namespace, pushed: isSwap ? origin?.pushed ?? null : param }),
        })
    }

    const setOpen = (open: boolean) => {
        if (open || requested === null || isNavigating.current) return
        isNavigating.current = true
        if (origin?.pushed === param) navigate(-1)
        else navigate({ search: withParam(search, param, null), hash }, { replace: true, state })
    }

    const open = key !== null && item !== null
    return {
        item,
        open,
        selectedKey: open ? key : null,
        isGone: open && items !== undefined && live === undefined,
        select,
        setOpen,
    }
}
