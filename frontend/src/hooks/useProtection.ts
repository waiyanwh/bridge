import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
    lockContext,
    setContextProtection,
    unlockContext,
    type ContextProtectionResponse,
    type ContextsResponse,
} from '@/api'
import { CONTEXTS_KEY } from '@/context/ClusterContext'

/** Mutation that changes the protection of one context. The answer is in the list of contexts at once. */
function useProtectionMutation<TVariables>(mutationFn: (variables: TVariables) => Promise<ContextProtectionResponse>) {
    const queryClient = useQueryClient()
    return useMutation<ContextProtectionResponse, Error, TVariables>({
        mutationFn,
        // A list that is still on its way describes the state before this change.
        onMutate: () => queryClient.cancelQueries({ queryKey: CONTEXTS_KEY }),
        onSuccess: (result) => {
            queryClient.setQueryData<ContextsResponse>(CONTEXTS_KEY, (previous) => previous && {
                ...previous,
                contexts: previous.contexts.map((context) => (context.name === result.contextName
                    ? { ...context, protected: result.protected, protectedBy: result.protectedBy, unlockedUntil: result.unlockedUntil }
                    : context)),
            })
        },
        onSettled: () => { void queryClient.invalidateQueries({ queryKey: CONTEXTS_KEY }) },
    })
}

export function useUnlockContext() {
    return useProtectionMutation<{ contextName: string; minutes: number }>(
        ({ contextName, minutes }) => unlockContext(contextName, minutes),
    )
}

export function useLockContext() {
    return useProtectionMutation<string>(lockContext)
}

export function useSetContextProtection() {
    return useProtectionMutation<{ contextName: string; isProtected: boolean }>(
        ({ contextName, isProtected }) => setContextProtection(contextName, isProtected),
    )
}
