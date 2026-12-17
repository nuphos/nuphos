import { requireDeviceAccess, deviceAccessDeps } from './box-access'

import type { DeviceAccessDeps } from './box-access'
import type { AgentDevice } from './store'

/** What a shell on a computer is opened for. */
export type ShellPurpose = 'exec' | 'terminal'

/**
 * The computer, when the actor may use it. Using a computer includes opening a shell on it and
 * signing its agents in and out: whoever it is shared with gets all of that (#7535).
 */
export function requireDeviceUse(
  actorId: string,
  teamId: string | undefined,
  deviceId: string,
  deps: DeviceAccessDeps = deviceAccessDeps,
): Promise<AgentDevice> {
  return requireDeviceAccess(actorId, teamId, deviceId, 'use', deps)
}
