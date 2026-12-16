// Switches on a computer, changed by whoever manages it from another computer: its automatic
// updates and its memory protection. They live on the computer; each is also noted for its card
// while it is offline (agent-registry-store.ts). Updating it now is computer-update.ts.

import { requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { requestInstances, setLocalAutoInstall } from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { agentDevices } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'

export type ComputerAutoInstallDeps = {
  /** The computer, when the actor may manage it in this team; throws otherwise. */
  manage: (actorId: string, teamId: string, deviceId: string) => Promise<{ userId: string }>
  online: (userId: string, deviceId: string) => Promise<boolean>
  set: typeof setLocalAutoInstall
  /** Notes the switch as the computer now has it, for its card while it is offline. */
  remember: (userId: string, deviceId: string, enabled: boolean) => Promise<unknown>
}

const autoInstallDeps: ComputerAutoInstallDeps = {
  manage: (actorId, teamId, deviceId) => requireDeviceAccess(actorId, teamId, deviceId, 'manage'),
  online: async (userId, deviceId) =>
    Boolean((await runtimePresenceStore().get(userId, deviceId))?.status),
  set: setLocalAutoInstall,
  remember: (userId, deviceId, autoInstall) =>
    agentDevices().updateOne({ userId, deviceId }, { $set: { autoInstall } }),
}

export type MemoryProtectionSetting = { enabled: boolean; stopDocker: boolean }

export type ComputerMemoryProtectionDeps = {
  manage: (actorId: string, teamId: string, deviceId: string) => Promise<{ userId: string }>
  online: (userId: string, deviceId: string) => Promise<boolean>
  set: typeof setLocalMemoryProtection
  remember: (userId: string, deviceId: string, prefs: MemoryProtectionSetting) => Promise<unknown>
}

/** Updates the computer's memory protection settings; it answers with the saved switches. */
export async function setLocalMemoryProtection(
  target: Parameters<typeof requestInstances>[0],
  prefs: MemoryProtectionSetting,
  options: Parameters<typeof requestInstances>[2] = {},
): Promise<MemoryProtectionSetting> {
  const answer = await requestInstances(target, { method: 'memoryProtection', ...prefs }, options)

  if (typeof answer.enabled !== 'boolean' || typeof answer.stopDocker !== 'boolean')
    throw new AppError(
      502,
      'agent_instance_invalid_response',
      'The computer returned an invalid answer.',
    )

  return { enabled: answer.enabled, stopDocker: answer.stopDocker }
}

const memoryProtectionDeps: ComputerMemoryProtectionDeps = {
  manage: autoInstallDeps.manage,
  online: autoInstallDeps.online,
  set: setLocalMemoryProtection,
  remember: (userId, deviceId, memoryProtection) =>
    agentDevices().updateOne({ userId, deviceId }, { $set: { memoryProtection } }),
}

/**
 * Whoever manages a computer turns its automatic updates on or off. The switch lives on the
 * computer, which updates itself when idle (cli-auto-update.ts, auto-update.ts on the Desktop).
 */
export async function setComputerAutoInstall(
  teamId: string,
  actorId: string,
  deviceId: string,
  enabled: boolean,
  deps = autoInstallDeps,
): Promise<{ enabled: boolean }> {
  const { userId } = await deps.manage(actorId, teamId, deviceId)

  if (!(await deps.online(userId, deviceId)))
    throw new AppError(
      409,
      'runtime_offline',
      'The computer is offline. Turn it on, then change this.',
    )

  const answer = await deps.set({ userId, actorId, deviceId, teamId }, enabled)

  await deps.remember(userId, deviceId, answer.enabled)

  return answer
}

/**
 * Whoever manages a computer updates automatic memory protection on it. The switches live on
 * the computer, which enforces the 80% / 90% / 95% reclamation rules (memory-protection.ts).
 */
export async function setComputerMemoryProtection(
  teamId: string,
  actorId: string,
  deviceId: string,
  prefs: MemoryProtectionSetting,
  deps = memoryProtectionDeps,
): Promise<MemoryProtectionSetting> {
  const { userId } = await deps.manage(actorId, teamId, deviceId)

  if (!(await deps.online(userId, deviceId)))
    throw new AppError(
      409,
      'runtime_offline',
      'The computer is offline. Turn it on, then change this.',
    )

  const answer = await deps.set({ userId, actorId, deviceId, teamId }, prefs)

  await deps.remember(userId, deviceId, answer)

  return answer
}
