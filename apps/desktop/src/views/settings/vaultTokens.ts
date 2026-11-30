import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'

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
