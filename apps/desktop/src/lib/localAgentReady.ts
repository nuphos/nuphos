import type { LocalAgentProvider, LocalRuntimeState } from '../api/device-types.ts'

/** Whether this computer has an agent CLI installed and signed in; null while still checking. */
export function localAgentReady(state: LocalRuntimeState | null): boolean | null {
  if (!state?.userId) return null
  const agents = Object.values(state.agents).filter((agent) => agent.available)

  if (agents.some((agent) => agent.cli === null)) return null

  return agents.some((agent) => agent.cli?.installed && agent.cli.loggedIn === true)
}

/** Must match `localRuntimeId` in the backend. */
export function localAgentId(
  userId: string,
  deviceId: string,
  provider: LocalAgentProvider,
): string {
  const id = `local_${userId}_${deviceId}`

  return provider === 'claude-code' ? id : `${id}_${provider}`
}
