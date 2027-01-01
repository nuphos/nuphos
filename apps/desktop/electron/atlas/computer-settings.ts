import { sealSettings } from '../vault/conversation.ts'

import { call } from './client.ts'

import type { CustomAgentInput } from '../../src/api/device-types.ts'

/** Turns a computer's automatic updates on or off; whoever manages it may. */
export function setDeviceAutoInstall(deviceId: string, teamId: string, enabled: boolean) {
  const path = `/teams/${encodeURIComponent(teamId)}/computers/${encodeURIComponent(deviceId)}`

  return call<{ enabled: boolean }>('PUT', `${path}/auto-install`, { enabled }, { retry: false })
}

export type MemoryProtectionSetting = { enabled: boolean; stopDocker: boolean }

/** Updates a computer's automatic memory protection settings; whoever manages it may. */
export function setDeviceMemoryProtection(
  deviceId: string,
  teamId: string,
  prefs: MemoryProtectionSetting,
) {
  const path = `/teams/${encodeURIComponent(teamId)}/computers/${encodeURIComponent(deviceId)}`

  return call<MemoryProtectionSetting>('PUT', `${path}/memory-protection`, prefs, { retry: false })
}

/** Sets the Custom ACP of another of the viewer's own computers, which must allow it there first. */
export async function setDeviceCustomAgent(
  deviceId: string,
  teamId: string,
  agent: CustomAgentInput,
) {
  const path = `/agent/devices/${encodeURIComponent(deviceId)}/agents/custom`
  const program = await sealSettings(teamId, deviceId, 'setCustomAgent', 'custom', agent)

  return call<void>('PUT', path, { ...program, teamId }, { retry: false })
}
