import { useQueries } from '@tanstack/react-query'
import { useMemo } from 'react'

import { giftQuotas, reportsFreeCredit } from '../components/agent/panel/creditNotice'
import { runtimeModelQuery, useRuntimeQuotasQuery } from '../lib/query/runtime.ts'

import type { RuntimeQuota } from '../types/runtime'

const EMPTY: ReadonlyMap<string, RuntimeQuota> = new Map()

/**
 * Each agent's usage, by runtime id, as the picker, the agent ranking and Billing read it: a
 * Box's free credit only while its OpenCode still answers with the free model (`giftQuotas`).
 * The banners ask about the chat's own model instead, so they read the query directly.
 */
export function useRuntimeQuotas(teamId?: string): ReadonlyMap<string, RuntimeQuota> {
  const { data } = useRuntimeQuotasQuery(teamId)
  // Quota is decoration: a failed read keeps whatever was shown before.
  const quotas = data ?? EMPTY
  // Only a runtime with free credit is asked for its model.
  const credited = teamId
    ? [...quotas.values()].filter(reportsFreeCredit).map((quota) => quota.runtimeId)
    : []
  const models = useQueries({
    queries: credited.map((runtimeId) => runtimeModelQuery(teamId ?? '', runtimeId)),
    // A string, so a poll that reads the same models keeps the same quotas.
    combine: (results) =>
      JSON.stringify(results.map((result, index) => [credited[index], result.data ?? null])),
  })

  return useMemo(() => {
    const byRuntime = new Map(JSON.parse(models) as [string, string | null][])

    return giftQuotas(quotas, (runtimeId) => byRuntime.get(runtimeId) ?? undefined)
  }, [quotas, models])
}
