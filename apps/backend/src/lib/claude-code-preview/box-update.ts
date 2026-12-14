// A Box's agents update the way a managed agent's do, from its runtime card: the
// host reports the CLI it runs, and Update installs the newest one on the machine
// (BOX_UPDATE_COMMAND). Restarting the host ends every turn running on it; the person
// who clicked Update asked for that, so it does not wait for them. The update also brings
// each npm agent CLI to its latest, and the restarted host reads every agent's models again,
// so new models show at once. Nothing is stored: the versions the host reports are the state.
// A `target` updates less: `runtime` Nuphos alone, and one agent CLI only that CLI, which the
// host installs and restarts by itself (`method: 'agentUpdate'`) so only its Tasks stop.

import { resumeBox } from '@/lib/agent/devices/box-instabox'
import {
  BOX_RUNTIME_UPDATE_COMMAND,
  BOX_UPDATE_COMMAND,
} from '@/lib/agent/devices/box-instabox-client'
import { requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { markBoxUpdateStarted } from '@/lib/agent/devices/box-updating'
import { localRuntimeId, parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { UPDATABLE_AGENTS } from '@/lib/agent/devices/local-runtime/agent-update-schema'
import { requestInstances } from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { getAgentDevice } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'
import { logError } from '@/lib/observability'

import { resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { OpenAbAcpClient } from './openab-acp-client'
import {
  RUNTIME_RELEASES_URL,
  latestAgentCliVersions,
  latestCliRelease,
  newerRuntimeVersion,
} from './runtime-release'

import type { TeamRuntimeEndpoint } from './team-openab-runtime'
import type { LocalAgentRef, LocalRuntimeRef } from '@/lib/agent/devices/local-runtime/address'
import type { UpdatableAgent } from '@/lib/agent/devices/local-runtime/agent-update-schema'
import type { LocalRuntimeStatus } from '@/lib/agent/devices/local-runtime/protocol'

/** What one Update installs: everything, Nuphos alone, or one agent CLI. */
export const BOX_UPDATE_TARGETS = ['all', 'runtime', ...UPDATABLE_AGENTS] as const
export type BoxUpdateTarget = (typeof BOX_UPDATE_TARGETS)[number]

export type BoxUpdateDeps = {
  isBox: (ref: LocalRuntimeRef) => Promise<boolean>
  /** Whether `actorId` may manage this Box in this team; only its team's administrators do. */
  canManage: (actorId: string, teamId: string, ref: LocalRuntimeRef) => Promise<boolean>
  status: (ref: LocalRuntimeRef) => Promise<LocalRuntimeStatus | undefined>
  latestVersion: () => Promise<{ version: string; url: string } | null>
  /** The latest release of each agent CLI the update installs, by provider. */
  latestAgentVersions: () => Promise<Partial<Record<string, string>>>
  update: (ref: LocalRuntimeRef, target: 'all' | 'runtime') => Promise<unknown>
  /** Asks the host, as `actorId`, to update that agent CLI and restart only that agent. */
  updateAgent: (
    ref: LocalRuntimeRef,
    actor: { actorId: string; teamId: string },
    provider: UpdatableAgent,
  ) => Promise<unknown>
  /** Notes the restart on the Box, so every viewer sees it updating rather than offline. */
  markUpdating: (ref: LocalRuntimeRef) => Promise<unknown>
}

/**
 * Whether the runtime at `endpoint` reports a running turn. Anything it cannot read as one
 * (unreachable, an older runtime's answer, leftover background tools) counts as idle:
 * refusing on those would block the update that fixes them.
 */
async function endpointHasActiveTurn(endpoint: TeamRuntimeEndpoint): Promise<boolean> {
  let client: OpenAbAcpClient | undefined

  try {
    client = await OpenAbAcpClient.connect({
      ...endpoint,
      connectTimeoutMs: 3_000,
      callTimeoutMs: 3_000,
    })
    await client.initialize()
    const inventory = await client.getRuntimeExecutionState()

    return (
      Array.isArray(inventory.sessions) &&
      inventory.sessions.some((snapshot: { state?: string }) => snapshot.state === 'active')
    )
  } catch {
    return false
  } finally {
    client?.close()
  }
}

/** Whether that agent is mid-turn, asked as `actorId`; an agent that cannot be reached counts as idle. */
export async function boxAgentBusy(teamId: string, runtimeId: string, actorId: string) {
  const endpoint = await resolveLocalRuntimeEndpoint(teamId, runtimeId, actorId, 'control').catch(
    () => null,
  )

  return endpoint ? endpointHasActiveTurn(endpoint) : false
}

const defaultDeps: BoxUpdateDeps = {
  isBox: async ({ userId, deviceId }) => Boolean((await getAgentDevice(userId, deviceId))?.box),
  canManage: async (actorId, teamId, { userId, deviceId }) => {
    const device = await requireDeviceAccess(actorId, teamId, deviceId, 'manage')

    return Boolean(device.box) && device.userId === userId
  },
  status: async ({ userId, deviceId }) =>
    (await runtimePresenceStore().get(userId, deviceId))?.status,
  latestVersion: latestCliRelease,
  latestAgentVersions: latestAgentCliVersions,
  update: ({ userId, deviceId }, target) =>
    resumeBox(
      userId,
      deviceId,
      target === 'runtime' ? BOX_RUNTIME_UPDATE_COMMAND : BOX_UPDATE_COMMAND,
    ),
  updateAgent: ({ userId, deviceId }, { actorId, teamId }, provider) =>
    // The host answers once the update started, and reports it in its status (`agentUpdate`).
    requestInstances(
      { userId, deviceId, actorId, teamId },
      { method: 'agentUpdate', provider },
      {},
    ),
  markUpdating: ({ userId, deviceId }) => markBoxUpdateStarted(userId, deviceId),
}

async function box(runtimeId: string, deps: BoxUpdateDeps) {
  const ref = parseLocalRuntimeId(runtimeId)

  return ref && (await deps.isBox(ref)) ? { ref, status: await deps.status(ref) } : null
}

/** The update a Box agent's card shows; undefined for any other computer, or a Box that is away. */
export async function boxUpdateStatus(runtimeId: string, deps = defaultDeps) {
  const found = await box(runtimeId, deps)

  if (!found?.status) return undefined
  const currentVersion = found.status.cliVersion
  const [release, latestAgents] = await Promise.all([
    deps.latestVersion(),
    deps.latestAgentVersions(),
  ])
  const { agentUpdate } = found.status
  let state: 'unknown' | 'current' | 'available' = 'unknown'

  if (currentVersion && release)
    state = newerRuntimeVersion(release.version, currentVersion) ? 'available' : 'current'
  // Every agent CLI the host runs, which the same update brings to its latest.
  const agents = Object.entries(found.status.agents).flatMap(([provider, agent]) =>
    agent.version
      ? [
          {
            provider,
            // The host reports "<provider> <version>".
            currentVersion: agent.version.split(' ').at(-1),
            latestVersion: latestAgents[provider],
            ...(agentUpdate?.updating === provider && { updating: true }),
            ...(agentUpdate?.error?.provider === provider && { error: agentUpdate.error.message }),
          },
        ]
      : [],
  )

  return {
    state,
    currentVersion,
    latestVersion: release?.version,
    releaseUrl: release?.url ?? RUNTIME_RELEASES_URL,
    agents,
    // What one Update can name alone; only a host that updates one CLI by itself says so.
    ...(agentUpdate && {
      targets: [
        'runtime',
        ...agents
          .map(({ provider }) => provider)
          .filter((provider) => (UPDATABLE_AGENTS as readonly string[]).includes(provider)),
      ],
    }),
  }
}

/** Every agent the host runs; one restart ends them all. */
export function hostAgents({ userId, deviceId }: LocalRuntimeRef, status: LocalRuntimeStatus) {
  const agents: LocalAgentRef[] = [
    ...(Object.keys(status.agents) as LocalAgentRef['provider'][]).map((provider) => ({
      userId,
      deviceId,
      provider,
    })),
    ...(status.instances ?? []).map(({ provider, instanceId }) => ({
      userId,
      deviceId,
      provider,
      instanceId,
    })),
  ]

  return agents.map(localRuntimeId)
}

export async function requestBoxUpdate(
  teamId: string,
  runtimeId: string,
  actorId: string,
  target: BoxUpdateTarget = 'all',
  deps = defaultDeps,
) {
  const found = await box(runtimeId, deps)

  if (!found) throw new AppError(409, 'runtime_not_managed', 'Update this agent on its host.')
  if (!(await deps.canManage(actorId, teamId, found.ref)))
    throw new AppError(404, 'device_not_found', 'Device is not available')
  if (!found.status)
    throw new AppError(409, 'runtime_offline', 'The computer is offline. Open it, then update.')
  if (target !== 'all' && target !== 'runtime') {
    if (!found.status.agentUpdate)
      throw new AppError(
        409,
        'agent_update_unsupported',
        'This computer updates its CLIs together. Use Update all.',
      )
    await deps.updateAgent(found.ref, { actorId, teamId }, target)

    return { target }
  }
  const release = await deps.latestVersion()

  if (!release)
    throw new AppError(
      503,
      'runtime_release_unavailable',
      'Could not check the latest release. Try again shortly.',
    )
  await startBoxUpdate(found.ref, deps, target)

  return { version: release.version }
}

/** Runs the update and notes it, from Update or the sweep (box-update-sweep.ts). */
export async function startBoxUpdate(
  ref: LocalRuntimeRef,
  deps: Pick<BoxUpdateDeps, 'update' | 'markUpdating'>,
  target: 'all' | 'runtime' = 'all',
): Promise<void> {
  await deps.update(ref, target)
  // After the command started: an update that could not start leaves the Box as it was. One
  // that started is reported as started even when the note fails; its card then reads offline.
  await deps.markUpdating(ref).catch((error: unknown) => {
    logError('agent.box.update_mark_failed', error, {
      user_id: ref.userId,
      device_id: ref.deviceId,
    })
  })
}
