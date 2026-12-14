import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { AppError } from '@/lib/errors'

import { requestComputerUpdate } from './computer-update'
import { latestRuntimeRelease, newerRuntimeVersion, RUNTIME_RELEASES_URL } from './runtime-release'
import { claudeCodePreviewRuntimeStatus } from './runtime-status'

import type { UpdateTarget } from './computer-update'
import type { RuntimeInstance } from './runtime-instances'
import type { PreviewRuntimeStatus } from './runtime-status'

/** Whether the release a runtime reports is the latest; its host applies any update. */
export async function runtimeUpdateStatus(
  provider: RuntimeInstance['provider'],
  observed: Pick<PreviewRuntimeStatus, 'runtimeVersion'>,
) {
  const release = await latestRuntimeRelease(provider)
  const currentVersion = observed.runtimeVersion
  let state: 'unknown' | 'current' | 'available' = 'unknown'

  if (currentVersion && release)
    state = newerRuntimeVersion(release.version, currentVersion) ? 'available' : 'current'

  return {
    state,
    currentVersion,
    latestVersion: release?.version,
    releaseUrl: release?.url ?? RUNTIME_RELEASES_URL,
  }
}

/** A Nuphos-side runtime's status card, with the release it could update to. */
export async function runtimeStatusWithUpdate(
  teamId: string,
  userId: string,
  instance: RuntimeInstance,
) {
  const status = await claudeCodePreviewRuntimeStatus(
    teamId,
    userId,
    instance.provider,
    instance.id,
  )

  return { ...status, runtimeUpdate: await runtimeUpdateStatus(instance.provider, status) }
}

/** An agent on a computer updates from here, by whoever manages that computer. */
export async function requestRuntimeUpdate(
  teamId: string,
  instance: RuntimeInstance,
  actorId?: string,
  target?: UpdateTarget,
) {
  const ref = instance.kind === 'local' ? parseLocalRuntimeId(instance.id) : undefined

  if (ref && actorId) return requestComputerUpdate(teamId, actorId, ref.deviceId, target)
  throw new AppError(409, 'runtime_not_managed', 'Update this agent on its host.')
}
