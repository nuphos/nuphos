import { useQuery } from '@tanstack/react-query'

import { api } from '../../api'
import { useThisComputer } from '../../hooks/useThisComputer'
import { vaultUsage } from '../../lib/runtimeQuota'

import { localSignIn } from './agentPresentation'

import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'

/** `instanceId` names an added agent; without one, the computer's own. */
export const vaultTokensKey = (deviceId: string, instanceId: string | undefined) =>
  ['device', deviceId, 'vault-tokens', instanceId ?? ''] as const

/** The Claude Code tokens the runtime's computer can read, as that computer reports them. */
export function useVaultTokens(
  teamId: string,
  deviceId: string,
  instanceId: string | undefined,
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
  const { deviceId = '', instanceId } = instance.local ?? {}
  const { data } = useVaultTokens(
    teamId,
    deviceId,
    instanceId,
    enabled && instance.provider === 'claude-code' && deviceId !== '',
  )
  const current = data?.current

  if (!current) return null

  return {
    current,
    token: data.tokens.find((each) => each.owner === current.owner && each.item === current.item),
  }
}

/**
 * How the card of a runtime its viewer manages signs it in, and its usage. A runtime on a Vault
 * token uses that token alone, so its Vault token section offers the sign-in instead: it lets go
 * of the token first.
 */
export function useVaultCard(
  teamId: string,
  instance: RuntimeInstance,
  manages: boolean,
  quota: RuntimeQuota | undefined,
) {
  const thisComputer = useThisComputer()
  const vault = useRuntimeVaultToken(teamId, instance, manages)

  return {
    signIn: manages && !vault ? localSignIn(instance, thisComputer) : undefined,
    usage: vaultUsage(quota, vault !== null),
  }
}
