import type { LocalRuntimePresence } from '@/lib/agent/devices/local-runtime/presence'
import type { AgentDevice } from '@/lib/agent/devices/store'

export type HostDevice = {
  target: { userId: string; actorId: string; deviceId: string; teamId: string }
  device: AgentDevice
  presence: LocalRuntimePresence
}

/** An agent the host already has, signed in or still pending. */
export function existingAgent({ device, presence }: HostDevice, instanceId: string): boolean {
  return (
    device.agents?.some((agent) => agent.instanceId === instanceId) === true ||
    presence.status?.instances?.some((instance) => instance.instanceId === instanceId) === true
  )
}
