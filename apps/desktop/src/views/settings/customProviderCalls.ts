// Where a custom provider is tested and saved: this computer's own agents through the main
// process, another computer's through the backend. Saving null removes it.

import { api } from '../../api'

import type { CustomProviderAgent, CustomProviderCheck, CustomProviderInput } from '../../api'

export type ProviderCalls = {
  /** Sends the test from the agent's computer, with its saved key when none is typed. */
  test: (value: CustomProviderInput) => Promise<CustomProviderCheck>
  save: (value: CustomProviderInput | null) => Promise<unknown>
}

export const localProviderCalls = (
  provider: CustomProviderAgent,
  instanceId?: string,
): ProviderCalls => ({
  test: (value) => api.localRuntimeCheckCustomProvider(provider, value, instanceId),
  save: (value) => api.localRuntimeSetCustomProvider(provider, value, instanceId),
})

/** `agent`: an added agent's instance id, or the provider for the computer's own. */
export const remoteProviderCalls = (
  deviceId: string,
  teamId: string,
  agent: string,
): ProviderCalls => ({
  test: (value) => api.boxCheckCustomProvider(deviceId, teamId, agent, value),
  save: (value) => api.boxSetCustomProvider(deviceId, teamId, agent, value),
})
