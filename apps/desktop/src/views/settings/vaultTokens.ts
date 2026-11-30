import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'

import type { RuntimeInstance } from '../../types/runtime'

export const vaultTokensKey = (deviceId: string, instanceId: string) =>
  ['device', deviceId, 'vault-tokens', instanceId] as const

/** The Claude Code tokens the runtime's computer can read, as that computer reports them. */
export function useVaultTokens(
  teamId: string,
  deviceId: string,
  instanceId: string,
  enabled = true,
) {
  return useQuery({
    queryKey: vaultTokensKey(deviceId, instanceId),
    queryFn: () => api.boxVaultTokens(deviceId, teamId, instanceId),
    retry: false,
    enabled,
  })
}

/** The Vault token a Claude Code runtime signs in with, and the item when its computer can still read it. */
export function useRuntimeVaultToken(teamId: string, instance: RuntimeInstance, enabled = true) {
  const { deviceId = '', instanceId = '' } = instance.local ?? {}
  const { data } = useVaultTokens(
    teamId,
    deviceId,
    instanceId,
    enabled && instance.provider === 'claude-code' && instanceId !== '',
  )
  const current = data?.current

  if (!current) return null

  return {
    current,
    token: data.tokens.find((each) => each.owner === current.owner && each.item === current.item),
  }
}
