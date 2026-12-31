import { call } from './client.ts'

import type {
  CustomProviderCheck,
  CustomProviderInput,
  RemoteCustomProvider,
} from '../../src/api/custom-provider-types.ts'

/** `agent`: an added agent's instance id, or the provider for the computer's own. */
const route = (deviceId: string, agent: string) =>
  `/agent/devices/${encodeURIComponent(deviceId)}/agents/${encodeURIComponent(agent)}/custom-provider`

const once = { retry: false, timeoutMs: 60_000 }

export async function deviceCustomProvider(
  deviceId: string,
  teamId: string,
  agent: string,
): Promise<RemoteCustomProvider | null> {
  const { provider } = await call<{ provider: RemoteCustomProvider | null }>(
    'GET',
    `${route(deviceId, agent)}?teamId=${encodeURIComponent(teamId)}`,
    undefined,
    once,
  )

  return provider
}

/** Null removes it. */
export async function setDeviceCustomProvider(
  deviceId: string,
  teamId: string,
  agent: string,
  value: CustomProviderInput | null,
): Promise<void> {
  if (value) await call('PUT', route(deviceId, agent), { ...value, teamId }, once)
  else
    await call(
      'DELETE',
      `${route(deviceId, agent)}?teamId=${encodeURIComponent(teamId)}`,
      undefined,
      once,
    )
}

export function checkDeviceCustomProvider(
  deviceId: string,
  teamId: string,
  agent: string,
  value: CustomProviderInput,
): Promise<CustomProviderCheck> {
  return call('POST', `${route(deviceId, agent)}/check`, { ...value, teamId }, once)
}
