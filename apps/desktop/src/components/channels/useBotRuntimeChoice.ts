import { useState } from 'react'

import { useNewConversationRuntime } from '../agent/panel/useNewConversationRuntime'

import type { RuntimeControl } from '../agent/panel/RuntimeSelector'

/**
 * Where a Bot being created will run: the runtime a new chat would start on, until another is
 * picked. A pick holds for this Bot only; the composer's saved choice stays as it was.
 */
export function useBotRuntimeChoice(teamId: string) {
  const {
    newConversationRuntime,
    runtimeInstances,
    runtimeInstancesLoading,
    runtimeInstancesError,
    runtimeQuotas,
  } = useNewConversationRuntime(teamId)
  const [pickedId, setPickedId] = useState<string>()
  const runtime =
    runtimeInstances.find((instance) => instance.id === pickedId) ?? newConversationRuntime
  const control: RuntimeControl = {
    teamId,
    value: runtime,
    options: runtimeInstances,
    quotas: runtimeQuotas,
    onSelect: setPickedId,
    loading: runtimeInstancesLoading,
    error: runtimeInstancesError,
  }

  return {
    runtime,
    control,
    loading: runtimeInstancesLoading,
    error: runtimeInstancesError,
  }
}
