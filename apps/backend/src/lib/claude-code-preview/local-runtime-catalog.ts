import {
  isPendingRemoval,
  keepsAgent,
  registryKey,
  reportedAgents,
  withReport,
} from '@/lib/agent/devices/agent-registry'
import {
  deviceAccessDeps,
  deviceOwner,
  listAccessibleDevices,
} from '@/lib/agent/devices/box-access'
import {
  localRuntimeId,
  localRuntimeUrl,
  parseLocalRuntimeId,
} from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { isActiveTeamMember } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'

import { hostRelease } from './host-release'
import { localAgentSignIn, requireLocalAgentAccess } from './local-agent-access'
import { signInRefusedRuntimes } from './runtime-auth-refusal'
import { runtimeLabel } from './runtime-provider'
import { localRuntimeKind, runtimeGone } from './runtime-refusal'

import type { LocalAgentSignIn } from './local-agent-access'
import type { RuntimeGoneReason } from './runtime-refusal'
import type { TeamRuntimeEndpoint } from './team-openab-runtime'
import type { RegisteredAgent } from '@/lib/agent/devices/agent-registry'
import type { DeviceAccessDeps } from '@/lib/agent/devices/box-access'
import type { LocalAgentRef } from '@/lib/agent/devices/local-runtime/address'
import type { LocalRuntimePresence } from '@/lib/agent/devices/local-runtime/presence'
import type {
  LocalAgentProvider,
  LocalAgentStatus,
  LocalRuntimeStatus,
} from '@/lib/agent/devices/local-runtime/protocol'
import type { LocalShareLevel } from '@/lib/agent/devices/local-share-types'
import type { AgentDevice, AgentDeviceBox } from '@/lib/agent/devices/store'

export type LocalRuntimeSummary = LocalAgentSignIn & {
  /** Who owns the computer; its address names the transport owner, which a handover keeps. */
  ownerUserId: string
  deviceId: string
  deviceLabel: string
  /** The agent's own name; absent while it has its provider's. */
  agentLabel?: string
  instanceId?: string
  /** The team member who added this agent through Nuphos; absent for older and default agents. */
  addedBy?: { userId: string; at: string }
  /** Whether the computer reports this agent right now. */
  online: boolean
  /** Why the CLI is unusable, as reported by its existing probe. */
  probeError?: string
  /** The custom provider the agent runs on now, by host. */
  customProvider?: string
  /** Provider usage the computer reported, raw; normalized in runtime-quota. */
  usage?: unknown
  /** When that computer read the usage above. */
  usageAt?: string
  /** Signed in with an API key rather than an account; never the key itself. */
  apiKey?: true
  /** Which account's quota the agent spends, hashed by that computer; see runtime-quota-shape. */
  accountKey?: string
  /** Present when the computer is a Box Nuphos made, rather than someone's own machine. */
  box?: Pick<AgentDeviceBox, 'provider'>
  /** Present when it is a teammate's own computer they share with the viewer; see local-share. */
  shared?: { level: Exclude<LocalShareLevel, 'off'> }
  /** The computer opens its desktop on request (runtime-desktop). */
  desktopOpen?: true
}

export type LocalRuntimeInstance = {
  id: string
  provider: LocalAgentProvider
  label: string
  status: 'active'
  kind: 'local'
  createdAt: string
  local: LocalRuntimeSummary
}

export type LocalRuntimeCatalogDeps = {
  access: DeviceAccessDeps
  isMember: (userId: string, teamId: string) => Promise<boolean>
  getPresence: (userId: string, deviceId: string) => Promise<LocalRuntimePresence | null>
  signInRefused: (runtimeIds: string[]) => Promise<Set<string>>
}

const defaultDeps: LocalRuntimeCatalogDeps = {
  access: deviceAccessDeps,
  isMember: (userId, teamId) => isActiveTeamMember(userId, teamId),
  getPresence: (userId, deviceId) => runtimePresenceStore().get(userId, deviceId),
  signInRefused: signInRefusedRuntimes,
}

/** Explicit instances never fall back to a provider's legacy default. */
export function reportedLocalAgent(
  status: LocalRuntimeStatus | undefined,
  ref: Pick<LocalAgentRef, 'provider' | 'instanceId'>,
): LocalAgentStatus | undefined {
  return ref.instanceId
    ? status?.instances?.find(
        (instance) => instance.instanceId === ref.instanceId && instance.provider === ref.provider,
      )
    : status?.agents[ref.provider]
}

/** Why a connected computer does not report this agent. */
function absentReason(
  status: LocalRuntimeStatus | undefined,
  ref: Pick<LocalAgentRef, 'provider' | 'instanceId'>,
): string {
  return (
    (ref.instanceId ? undefined : status?.agentErrors?.[ref.provider]) ??
    'The agent is not running there.'
  )
}

/**
 * The agents this person may place a conversation on, in a team they belong to:
 * their own computers, the team's computers Nuphos made, and teammates' computers shared with them.
 */
export async function listOwnLocalRuntimes(
  teamId: string,
  userId: string,
  deps: LocalRuntimeCatalogDeps = defaultDeps,
): Promise<LocalRuntimeInstance[]> {
  if (!(await deps.isMember(userId, teamId))) return []
  const devices = await listAccessibleDevices(userId, teamId, deps.access)
  const listed = await Promise.all(
    devices.map(async (device): Promise<LocalRuntimeInstance[]> => {
      // A teammate's computer: the desktop's approval wait still reads its level. One Nuphos
      // made for the team is every member's to run on, as their own.
      const shared = !device.box && deviceOwner(device) !== userId
      const presence = await deps.getPresence(device.userId, device.deviceId)
      // Every agent this computer ever had signed in, plus whatever it reports now (an
      // added agent appears once signed in; until then only its sign-in reaches it).
      const known = new Map<string, RegisteredAgent>()
      const registered = new Set((device.agents ?? []).map(registryKey))
      // One removed while the computer was offline stays gone until the computer deletes it.
      const seen = [...(device.agents ?? []), ...reportedAgents(presence?.status)].filter(
        (agent) => !isPendingRemoval(agent, device.removedAgents ?? []),
      )

      for (const agent of seen)
        known.set(registryKey(agent), withReport(known.get(registryKey(agent)), agent))
      // A host from before its inventory (#6501) reports every installed CLI's own agent: one
      // never signed in, such as a CLI no one set up, is left out.
      const running = [...known.values()].filter(
        (agent) =>
          agent.instanceId ||
          presence?.status?.agentInventory ||
          registered.has(registryKey(agent)) ||
          agent.signedIn === true,
      )
      const idOf = ({ provider, instanceId }: RegisteredAgent) =>
        localRuntimeId({
          userId: device.userId,
          deviceId: device.deviceId,
          provider,
          instanceId,
        })
      const refused = await deps.signInRefused(running.map(idOf))

      return Promise.all(
        running.map(async (agent): Promise<LocalRuntimeInstance> => {
          const { provider, instanceId, label } = agent
          const id = idOf(agent)
          const reported = presence ? reportedLocalAgent(presence.status, agent) : undefined
          const added = device.addedAgents?.find((entry) => entry.instanceId === registryKey(agent))

          return {
            id,
            provider,
            label: `${label ?? runtimeLabel(provider)} in ${device.label}`,
            status: 'active',
            kind: 'local',
            createdAt: device.createdAt.toISOString(),
            local: {
              ownerUserId: deviceOwner(device),
              deviceId: device.deviceId,
              deviceLabel: device.label,
              ...(label ? { agentLabel: label } : {}),
              ...(presence?.status?.desktopOpen === true ? { desktopOpen: true as const } : {}),
              ...(device.box ? { box: { provider: device.box.provider } } : {}),
              ...(shared ? { shared: { level: 'full' as const } } : {}),
              ...(instanceId ? { instanceId } : {}),
              ...(added ? { addedBy: { userId: added.userId, at: added.at.toISOString() } } : {}),
              // Reachable right now; offline, the last report still says who is signed in.
              online: reported !== undefined,
              ...localAgentSignIn(
                device,
                agent,
                reported ? reported.cli.loggedIn : agent.signedIn,
                refused.has(id),
              ),
              ...(reported?.cli.probeError ? { probeError: reported.cli.probeError } : {}),
              ...(reported?.cli.customProvider
                ? { customProvider: reported.cli.customProvider }
                : {}),
              // Offline with a reason: the computer is connected, the agent is not on it.
              ...(presence?.status && !reported
                ? { probeError: absentReason(presence.status, agent) }
                : {}),
              ...(reported?.accountKey ? { accountKey: reported.accountKey } : {}),
              ...(reported?.cli.loggedIn && reported.cli.apiKey ? { apiKey: true as const } : {}),
              ...(reported?.usage !== undefined
                ? {
                    usage: reported.usage,
                    ...(reported.usageAt ? { usageAt: reported.usageAt } : {}),
                  }
                : {}),
            },
          }
        }),
      )
    }),
  )

  return listed.flat()
}

/**
 * Checked on every turn and control call: someone who may use the computer, in a
 * team they still belong to.
 */
export async function resolveLocalRuntimeEndpoint(
  teamId: string,
  runtimeId: string,
  userId: string,
  /** `login` and `steer` use the control channel: `login` for the agent's own sign-in, so signed
   * out is fine; `steer` for new input to a running turn, so its sign-in must still be current. */
  purpose: 'transport' | 'steer' | 'control' | 'login',
  deps: LocalRuntimeCatalogDeps = defaultDeps,
): Promise<TeamRuntimeEndpoint & { runtimeId: string }> {
  const ref = parseLocalRuntimeId(runtimeId)
  const gone = (reason: RuntimeGoneReason, device?: AgentDevice) =>
    runtimeGone({
      reason,
      teamId,
      runtimeId,
      kind: ref && localRuntimeKind(ref, device),
      purpose,
    })

  if (!ref) throw gone('invalid_id')
  if (!(await deps.isMember(userId, teamId))) throw gone('not_member')
  const device = await requireLocalAgentAccess(userId, teamId, ref, purpose, deps.access).catch(
    (error: unknown) => {
      throw error instanceof AppError && error.status === 404 ? gone('no_access') : error
    },
  )

  if (device.userId !== ref.userId) throw gone('not_owner', device)
  // One removed while its computer was offline is gone, not waiting for the computer.
  if (isPendingRemoval(ref, device.removedAgents ?? [])) throw gone('pending_removal', device)
  const label = `${runtimeLabel(ref.provider)} in ${device.label}`
  const kept = keepsAgent(ref, device)
  // An offline Box is not woken here: the session queue waits for it (queued-turn.ts).
  const presence = await deps.getPresence(ref.userId, ref.deviceId)
  const agent = reportedLocalAgent(presence?.status, ref)
  const offlineCause = presence ? 'agent_unreported' : 'no_presence' // logged by adopt_failed

  // Removed from its computer: no report will bring it back, so it is gone, not offline.
  if (!agent && !kept && purpose !== 'login') throw gone('not_kept', device)
  // Signing in needs only the computer: an agent added a moment ago may not be in its last
  // report yet, and the host's own sign-in answers for it (the login retries while it starts).
  if (!presence || (!agent && purpose !== 'login'))
    throw new AppError(
      409,
      'runtime_offline',
      presence
        ? `${label} is not available, though its computer is connected. ${absentReason(presence.status, ref)}`
        : 'The computer running this agent is offline. Open Nuphos on it with the local agent turned on.',
      // The placement just authorized: a send to an offline computer queues for it (queueForOfflineComputer).
      { runtimeId, deviceId: ref.deviceId, runtimeLabel: label, cause: offlineCause },
    )
  if (agent?.cli.probeError && purpose !== 'login')
    throw new AppError(409, 'runtime_not_installed', agent.cli.probeError)
  // Only new input needs the CLI signed in. Checking or stopping a turn does not, so a status
  // read still reaches a signed-out agent instead of reading as a runtime that is away.
  if (agent?.cli.loggedIn === false && (purpose === 'transport' || purpose === 'steer'))
    throw new AppError(
      409,
      'runtime_login_required',
      `Sign in to ${runtimeLabel(ref.provider)} from the Runtimes page before it can run conversations.`,
    )

  const host = hostRelease(presence)

  return {
    url: localRuntimeUrl(ref, teamId, userId),
    authKey: purpose === 'transport' ? 'transport' : 'control',
    runtimeId,
    external: true,
    local: { userId: ref.userId, deviceId: ref.deviceId },
    ...(host ? { host } : {}),
    ...(ref.provider === 'claude-code' ? {} : { provider: ref.provider }),
    ...(presence.status?.backendUrl ? { backendUrl: presence.status.backendUrl } : {}),
  }
}
