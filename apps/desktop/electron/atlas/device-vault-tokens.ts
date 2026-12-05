import { call } from './client.ts'

import type { VaultRef, VaultTokens } from '../../src/api/device-types.ts'

/** `instanceId` adds the token that agent signs in with now. */
export function deviceVaultTokens(
  deviceId: string,
  teamId: string,
  instanceId?: string,
): Promise<VaultTokens> {
  const agent = instanceId ? `&agent=${encodeURIComponent(instanceId)}` : ''

  return call(
    'GET',
    `/agent/devices/${encodeURIComponent(deviceId)}/agents/vault-tokens?teamId=${encodeURIComponent(teamId)}${agent}`,
    undefined,
    { retry: false, timeoutMs: 40_000 },
  )
}
/**
 * Signs a Claude Code agent in with `token`, or with its own login again (null): an added one
 * by `instanceId`, else the computer's own.
 */
export function setDeviceVaultToken(
  deviceId: string,
  teamId: string,
  instanceId: string | undefined,
  token: VaultRef | null,
): Promise<void> {
  const agent = instanceId ? `/${encodeURIComponent(instanceId)}` : ''

  return call(
    'PUT',
    `/agent/devices/${encodeURIComponent(deviceId)}/agents${agent}/vault-token?teamId=${encodeURIComponent(teamId)}`,
    { token },
    { retry: false, timeoutMs: 50_000 },
  )
}
