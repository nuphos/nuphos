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

/** The caller added this agent and it never signed in, so cancelling its setup may remove it. */
export function ownPendingAgent(
  { device, presence, target }: HostDevice,
  instanceId: string,
): boolean {
  const reported = presence.status?.instances?.find(
    (instance) => instance.instanceId === instanceId,
  )

  return (
    device.addedAgents?.some(
      (entry) => entry.instanceId === instanceId && entry.userId === target.actorId,
    ) === true &&
    !device.agents?.some((agent) => agent.instanceId === instanceId) &&
    // An older host reports no state, so only a reported pending one counts.
    (!reported || reported.state === 'pending')
  )
}
