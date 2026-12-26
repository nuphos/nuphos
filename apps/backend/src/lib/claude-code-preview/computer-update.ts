// A computer's software, updated by whoever manages it from another computer. Its host reports
// the Nuphos it runs and the release it would restart into (`app`), and each agent CLI it runs;
// Update asks the host itself. `method: 'update'` restarts it into that release, which ends every
// turn on it: the person who clicked Update asked for that, so it does not wait for them.
// `method: 'agentUpdate'` installs one CLI's newest release and restarts only that agent, so only
// its Tasks stop. Nothing is stored: the host's report is the state. A host from before either
// leaves it out of its report, and Update says to update on that computer. A computer that is
// asleep is started, and updated once it is back.

import { requireDeviceAccess } from '@/lib/agent/devices/box-access'
import { wakeOfflineComputer } from '@/lib/agent/devices/box-wake'
import { localRuntimeId, parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { UPDATABLE_AGENTS } from '@/lib/agent/devices/local-runtime/agent-update-schema'
import { requestInstances, updateLocalApp } from '@/lib/agent/devices/local-runtime/instances'
import {
  failedPresenceReads,
  runtimePresenceStore,
} from '@/lib/agent/devices/local-runtime/presence'
import { statusAgents } from '@/lib/agent/devices/local-runtime/status-agents'
import { AppError } from '@/lib/errors'

import { resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { OpenAbAcpClient } from './openab-acp-client'
import { RUNTIME_RELEASES_URL, latestAgentCliVersions } from './runtime-release'

import type { TeamRuntimeEndpoint } from './team-openab-runtime'
import type { LocalRuntimeRef } from '@/lib/agent/devices/local-runtime/address'
import type { UpdatableAgent } from '@/lib/agent/devices/local-runtime/agent-update-schema'
import type {
  LocalAgentProvider,
  LocalRuntimeStatus,
} from '@/lib/agent/devices/local-runtime/protocol'

/** What one Update installs: Nuphos, or one agent CLI. `all`, which clients before `target` mean, is Nuphos. */
export const UPDATE_TARGETS = ['all', 'runtime', ...UPDATABLE_AGENTS] as const
export type UpdateTarget = (typeof UPDATE_TARGETS)[number]

type HostRequest = Parameters<typeof requestInstances>[0]

export type ComputerUpdateDeps = {
  /** The computer, when `actorId` may manage it in this team; throws otherwise. */
  manage: (actorId: string, teamId: string, deviceId: string) => Promise<{ userId: string }>
  status: (
    ref: Pick<LocalRuntimeRef, 'userId' | 'deviceId'>,
  ) => Promise<LocalRuntimeStatus | undefined>
  /** Starts a computer that is asleep and starts again on request; true when it is coming up. */
  wake: (ref: Pick<LocalRuntimeRef, 'userId' | 'deviceId'>) => Promise<boolean>
  /** The latest release of each agent CLI, by provider. */
  latestAgentVersions: () => Promise<Partial<Record<string, string>>>
  update: (to: HostRequest) => Promise<unknown>
  updateAgent: (to: HostRequest, provider: UpdatableAgent) => Promise<unknown>
}

const defaultDeps: ComputerUpdateDeps = {
  manage: (actorId, teamId, deviceId) => requireDeviceAccess(actorId, teamId, deviceId, 'use'),
  status: async ({ userId, deviceId }) =>
    (await runtimePresenceStore().get(userId, deviceId))?.status,
  wake: ({ userId, deviceId }) => wakeOfflineComputer(userId, deviceId),
  latestAgentVersions: latestAgentCliVersions,
  update: (to) => updateLocalApp(to),
  // The host answers once the update started, and reports it in its status (`agentUpdate`).
  updateAgent: (to, provider) => requestInstances(to, { method: 'agentUpdate', provider }, {}),
}

const isAgent = (target: string): target is UpdatableAgent =>
  (UPDATABLE_AGENTS as readonly string[]).includes(target)

// Hosts before the probe-version fix (CLI 0.41.2 / Desktop 0.175.0) omitted `version` when
// rejecting a CLI below its minimum version, naming the version only in `cli.probeError`.
const probeErrorVersion = (cli?: { probeError?: string }) =>
  /\b(\d+\.\d+\.\d+)\s+is too old to run here\./u.exec(cli?.probeError ?? '')?.[1]

function reportedAgentVersions(status: LocalRuntimeStatus): Map<LocalAgentProvider, string> {
  const versions = new Map<LocalAgentProvider, string>()

  for (const agent of statusAgents(status)) {
    // The host reports "<provider> <version>".
    const version = agent.version?.trim().split(/\s+/u).at(-1) ?? probeErrorVersion(agent.cli)

    if (version && !versions.has(agent.provider)) versions.set(agent.provider, version)
  }

  return versions
}

/** The software a computer's agent card shows; undefined while the computer is away. */
export async function computerUpdateStatus(runtimeId: string, deps = defaultDeps) {
  const ref = parseLocalRuntimeId(runtimeId)
  const status = ref && (await deps.status(ref))

  if (!status) return undefined
  const { app, agentUpdate } = status
  const latestAgents = await deps.latestAgentVersions()
  const release = app?.update?.ready ? app.update.version : undefined
  const agents = [...reportedAgentVersions(status)].map(([provider, currentVersion]) => ({
    provider,
    currentVersion,
    latestVersion: latestAgents[provider],
    ...(agentUpdate?.updating === provider && { updating: true }),
    ...(agentUpdate?.error?.provider === provider && { error: agentUpdate.error.message }),
  }))

  return {
    state: release ? 'available' : app ? 'current' : 'unknown',
    currentVersion: app?.version ?? status.cliVersion,
    latestVersion: release ?? app?.version,
    releaseUrl: RUNTIME_RELEASES_URL,
    agents,
    // What one Update can name: Nuphos once the host has a release to restart into, and each CLI
    // a host that updates them reports.
    targets: [
      ...(release ? ['runtime'] : []),
      ...(agentUpdate ? agents.map(({ provider }) => provider).filter(isAgent) : []),
    ],
  }
}

/** `computer.userId`, when the request names one (a runtime id does), must be its owner. */
export async function requestComputerUpdate(
  teamId: string,
  actorId: string,
  computer: { deviceId: string; userId?: string },
  target: UpdateTarget = 'all',
  deps = defaultDeps,
) {
  const { deviceId } = computer
  const { userId } = await deps.manage(actorId, teamId, deviceId)

  if (computer.userId && computer.userId !== userId)
    throw new AppError(404, 'device_not_found', 'Device is not available')
  const status = await deps.status({ userId, deviceId })

  if (!status)
    throw new AppError(
      409,
      'runtime_offline',
      (await deps.wake({ userId, deviceId }))
        ? 'The computer is starting. Update once it is back.'
        : 'The computer is offline. Turn it on, then update.',
    )
  const to = { userId, deviceId, actorId, teamId }

  if (isAgent(target)) {
    if (!status.agentUpdate)
      throw new AppError(
        409,
        'agent_update_unsupported',
        'This computer cannot update its CLIs from here yet. Update Nuphos on it first.',
      )
    await deps.updateAgent(to, target)

    return { target }
  }
  const release = status.app?.update

  if (status.app && !release?.ready)
    throw new AppError(409, 'app_update_not_ready', 'No update is downloaded on that computer yet.')
  if (!release?.ready)
    throw new AppError(
      409,
      'app_update_unsupported',
      // What updates it there: the CLI on a server or a computer from Nuphos, else the Desktop.
      status.cliVersion
        ? 'This computer cannot update Nuphos from here yet. Run “nuphos update” in a terminal on it, or turn on Install updates automatically in its Settings.'
        : 'This computer cannot update Nuphos from here yet. Restart Nuphos on it from its Help menu to update.',
    )
  await deps.update(to)

  return { version: release.version }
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

/**
 * Whether that agent is mid-turn, asked as `actorId`; an agent that cannot be reached counts as
 * idle. A failed presence read says nothing about the agent, so then it counts as busy.
 */
export async function agentBusy(teamId: string, runtimeId: string, actorId: string) {
  const failedBefore = failedPresenceReads()
  const endpoint = await resolveLocalRuntimeEndpoint(teamId, runtimeId, actorId, 'control').catch(
    () => null,
  )

  const active = endpoint ? await endpointHasActiveTurn(endpoint) : false

  return active || failedPresenceReads() !== failedBefore
}

/** Every agent the host runs; one restart ends them all. */
export function hostAgents({ userId, deviceId }: LocalRuntimeRef, status: LocalRuntimeStatus) {
  return statusAgents(status).map(({ provider, instanceId }) =>
    localRuntimeId({ userId, deviceId, provider, ...(instanceId ? { instanceId } : {}) }),
  )
}
