import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
    createTunnel,
    deleteTunnel,
    fetchTunnels,
    withContext,
    type CreateTunnelRequest,
    type TunnelInfo,
    type TunnelsResponse,
} from '@/api'
import { useActiveContext } from '@/context/ClusterContext'
import { usePollInterval } from './usePollInterval'
import { useQueryKeepingError } from './useQueryKeepingError'

/** Port forwards belong to the Bridge process and outlive context switches, so this key is not cluster-scoped. */
const TUNNELS_KEY = ['tunnels'] as const

export function useTunnels() {
    const refetchInterval = usePollInterval()
    return useQueryKeepingError<TunnelsResponse>({
        queryKey: TUNNELS_KEY,
        queryFn: ({ signal }) => fetchTunnels(signal),
        refetchInterval,
    })
}

export function useCreateTunnel() {
    const queryClient = useQueryClient()
    const context = useActiveContext()
    return useMutation<TunnelInfo, Error, CreateTunnelRequest>({
        // Opening a tunnel targets the connected cluster, so it is pinned like any other cluster write.
        mutationFn: (request) => withContext(context, () => createTunnel(request)),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: TUNNELS_KEY }),
    })
}

export function useDeleteTunnel() {
    const queryClient = useQueryClient()
    return useMutation<void, Error, string>({
        mutationFn: deleteTunnel,
        onSuccess: () => queryClient.invalidateQueries({ queryKey: TUNNELS_KEY }),
    })
}
