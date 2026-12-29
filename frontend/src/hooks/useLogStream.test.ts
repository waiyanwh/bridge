import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STREAM_CONTEXT_SWITCHED } from '@/api'
import { useLogStream } from './useLogStream'

const checkContext = vi.hoisted(() => vi.fn())
vi.mock('@/context/ClusterContext', () => ({ useCheckContext: () => checkContext }))

class FakeSocket {
    static last: FakeSocket
    onopen: (() => void) | null = null
    onclose: ((event: { code: number }) => void) | null = null
    constructor() {
        FakeSocket.last = this
    }
    close() {}
}

beforeEach(() => {
    checkContext.mockClear()
    vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const parse = (data: string) => [data]

describe('useLogStream', () => {
    it('asks for the active cluster at once when the stream ends because of a switch', () => {
        const { result } = renderHook(() => useLogStream({ url: 'ws://bridge/logs', parse }))
        act(() => FakeSocket.last.onopen?.())
        expect(result.current.status).toBe('open')
        act(() => FakeSocket.last.onclose?.({ code: STREAM_CONTEXT_SWITCHED }))
        expect(result.current.status).toBe('switched')
        expect(checkContext).toHaveBeenCalledTimes(1)
    })

    it('treats every other close as an ordinary end', () => {
        const { result } = renderHook(() => useLogStream({ url: 'ws://bridge/logs', parse }))
        act(() => FakeSocket.last.onopen?.())
        act(() => FakeSocket.last.onclose?.({ code: 1000 }))
        expect(result.current.status).toBe('closed')
        expect(checkContext).not.toHaveBeenCalled()
    })
})
