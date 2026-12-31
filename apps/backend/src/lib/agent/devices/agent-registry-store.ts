import { agentConversations } from '@/lib/agent/db/shared'
import {
  forgetAuthRefusal,
  signInRefusedRuntimes,
} from '@/lib/claude-code-preview/runtime-auth-refusal'
import { runtimeLabel, runtimeProvider } from '@/lib/claude-code-preview/runtime-provider'
import { logError, logEvent } from '@/lib/observability'

import {
  goneAdditions,
  isPendingRemoval,
  mergeAgentRegistry,
  registryKey,
  renameRegisteredAgent,
  reportedAgents,
  signedInAgents,
  signedOutAgents,
} from './agent-registry'
import { localRuntimeId, parseLocalRuntimeId } from './local-runtime/address'
import { agentSignedOut } from './presence-alerts'
import { agentDevices } from './store'

import type { AgentAddition, PendingRemoval, PendingReset, RegisteredAgent } from './agent-registry'
import type { LocalRuntimeStatus, RemovableAgent } from './local-runtime/protocol'
import type { RequestOrigin } from '@/lib/request-origin'

function reportedToggles(status: LocalRuntimeStatus) {
  return {
    ...(typeof status.autoInstall === 'boolean' ? { autoInstall: status.autoInstall } : {}),
    ...(status.memoryProtection ? { memoryProtection: status.memoryProtection } : {}),
  }
}

/**
 * Notes that the host reported in, and keeps the agents a status report shows signed in
 * listed after the computer goes offline (not one a Vault-shared token signs in, which lives
 * only while it is shared). Who added an agent is forgotten once it is gone.
 */
export async function recordDeviceAgents(
  userId: string,
  deviceId: string,
  status: LocalRuntimeStatus,
  from?: RequestOrigin,
): Promise<void> {
  const device = await agentDevices().findOne(
    { userId, deviceId },
    { projection: { agents: 1, addedAgents: 1, removedAgents: 1 } },
  )

  if (!device) return
  const shared = new Set(status.instances?.flatMap((i) => (i.vault ? [i.instanceId] : [])))
  // An agent removed while the computer was offline does not rejoin before it is deleted.
  const reported = reportedAgents(status).filter(
    (agent) =>
      !isPendingRemoval(agent, device.removedAgents ?? []) &&
      !(agent.instanceId && shared.has(agent.instanceId)),
  )
  const next = mergeAgentRegistry(device.agents ?? [], reported, status)
  // Pulled by id, so an addition noted since the read above is never overwritten.
  const gone = goneAdditions(device.addedAgents ?? [], next ?? device.agents ?? [], status)

  // The registry as this write found it, so one sign-out is told once however many reports race.
  const before = await agentDevices().findOneAndUpdate(
    { userId, deviceId },
    {
      $set: {
        lastSeenAt: new Date(),
        ...(from ? { lastSeen: from } : {}),
        // Kept so its card shows the switches while it is offline (computer-app-update).
        ...reportedToggles(status),
        // From here its record holds every agent it lists, so one left out was removed (keepsAgent).
        ...(status.agentInventory ? { listsAgents: true as const } : {}),
        ...(next ? { agents: next } : {}),
      },
      ...(gone.length > 0 ? { $pull: { addedAgents: { instanceId: { $in: gone } } } } : {}),
    },
    { projection: { agents: 1 }, returnDocument: 'before' },
  )

  for (const agent of next ? signedOutAgents(before?.agents ?? [], next) : []) {
    const id = localRuntimeId({ userId, deviceId, ...agent })

    // A turn that was refused first already told its owner.
    if (!(await signInRefusedRuntimes([id])).has(id)) await reportSignedOut(userId, deviceId, agent)
  }
  // Its CLI signed in again there, which ends a refusal of the old sign-in.
  for (const agent of next ? signedInAgents(before?.agents ?? [], next) : [])
    await forgetAuthRefusal(localRuntimeId({ userId, deviceId, ...agent }))
}

/** A turn refused an agent's sign-in while its computer still reports it signed in. */
export async function reportRefusedSignIn(runtimeId: string): Promise<void> {
  const ref = parseLocalRuntimeId(runtimeId)

  if (!ref) return
  const { userId, deviceId } = ref
  const device = await agentDevices().findOne({ userId, deviceId }, { projection: { agents: 1 } })
  const agent = device?.agents?.find((entry) => registryKey(entry) === registryKey(ref))

  // One the registry already reads signed out was told then.
  if (agent?.signedIn !== false) await reportSignedOut(userId, deviceId, agent ?? ref)
}

/**
 * An agent whose sign-in ended, such as an expired login: every conversation on it waits to fail
 * its next turn. An operator hears it once rather than on each failure, and so does the person
 * who can sign it in again, before the first of those turns fails (#4489).
 */
async function reportSignedOut(
  userId: string,
  deviceId: string,
  agent: Pick<RegisteredAgent, 'provider' | 'instanceId' | 'label'>,
) {
  const runtimeId = localRuntimeId({ userId, deviceId, ...agent })
  const conversationCount = await agentConversations()
    .countDocuments({ runtimeId, archivedAt: { $exists: false } })
    .catch(() => null)

  logEvent('warn', 'agent.runtime.signed_out', {
    runtime_id: runtimeId,
    user_id: userId,
    device_id: deviceId,
    provider: agent.provider,
    conversation_count: conversationCount,
  })
  await agentSignedOut(userId, deviceId, {
    runtimeId,
    label: agent.label ?? runtimeLabel(runtimeProvider(agent.provider)),
    conversations: conversationCount,
  }).catch((error: unknown) => {
    logError('push.agent_signed_out_failed', error)
  })
}

export async function renameDeviceAgent(
  userId: string,
  deviceId: string,
  key: string,
  label: string,
): Promise<boolean> {
  const device = await agentDevices().findOne({ userId, deviceId }, { projection: { agents: 1 } })
  const next = renameRegisteredAgent(device?.agents ?? [], key, label)

  if (next) await agentDevices().updateOne({ userId, deviceId }, { $set: { agents: next } })

  return next !== null
}

/** Names the custom agent a host just added, whether or not its own report has arrived yet. */
export async function nameCustomAgent(
  userId: string,
  deviceId: string,
  label: string,
): Promise<void> {
  await agentDevices().updateOne(
    { userId, deviceId, agents: { $not: { $elemMatch: { provider: 'custom' } } } },
    { $push: { agents: { provider: 'custom', label, signedIn: true } } },
  )
  await renameDeviceAgent(userId, deviceId, 'custom', label)
}

/** A backstop: entries leave with their agent (goneAdditions), and a host lists at most 100. */
const ADDITIONS_KEPT = 100

/** Notes who added an agent; a retry of the same instance keeps the first entry. */
export async function recordAgentAddition(
  userId: string,
  deviceId: string,
  addition: AgentAddition,
): Promise<void> {
  await agentDevices().updateOne(
    { userId, deviceId, 'addedAgents.instanceId': { $ne: addition.instanceId } },
    { $push: { addedAgents: { $each: [addition], $slice: -ADDITIONS_KEPT } } },
  )
}

/** Forgets an addition whose agent was never made. */
export async function forgetAgentAddition(
  userId: string,
  deviceId: string,
  instanceId: string,
): Promise<void> {
  await agentDevices().updateOne({ userId, deviceId }, { $pull: { addedAgents: { instanceId } } })
}

/**
 * Drops one agent from a computer's registry, the only way a signed-in agent leaves it.
 * A computer's own agent is its provider's entry without an instance id (null also matches
 * absent). Its host removing it deletes its accounts, so its sign-in goes too.
 */
export async function removeDeviceAgent(
  userId: string,
  deviceId: string,
  agent: RemovableAgent,
): Promise<void> {
  const key = 'instanceId' in agent ? agent.instanceId : agent.provider

  await agentDevices().updateOne(
    { userId, deviceId },
    {
      $pull: {
        agents: { instanceId: null, ...agent },
        addedAgents: { instanceId: key },
        signIns: { agent: key },
      },
    },
  )
}

/** Matches a pending entry for this agent; a default agent's has no instance id. */
const sameAgent = (agent: RemovableAgent) =>
  'instanceId' in agent
    ? { 'agent.instanceId': agent.instanceId }
    : { 'agent.provider': agent.provider, 'agent.instanceId': { $exists: false } }

/** Notes an agent removed while its computer was offline, for the computer to delete later.
 *  A repeat removal of the same agent (a double click, a retry) adds nothing. */
export async function recordAgentRemoval(
  userId: string,
  deviceId: string,
  removal: PendingRemoval,
): Promise<void> {
  await agentDevices().updateOne(
    { userId, deviceId, removedAgents: { $not: { $elemMatch: sameAgent(removal.agent) } } },
    { $push: { removedAgents: removal } },
  )
}

/** Forgets a pending removal the computer has carried out. */
export async function forgetAgentRemoval(
  userId: string,
  deviceId: string,
  id: string,
): Promise<void> {
  await agentDevices().updateOne({ userId, deviceId }, { $pull: { removedAgents: { id } } })
}

/** Notes a reset for the computer to run later. One already pending for the agent stands:
 *  a second would only sign it out again. */
export async function recordAgentReset(
  userId: string,
  deviceId: string,
  reset: PendingReset,
): Promise<void> {
  await agentDevices().updateOne(
    { userId, deviceId, pendingResets: { $not: { $elemMatch: sameAgent(reset.agent) } } },
    { $push: { pendingResets: reset } },
  )
}

/** Forgets a pending reset the computer has run, or never will. */
export async function forgetAgentReset(
  userId: string,
  deviceId: string,
  id: string,
): Promise<void> {
  await agentDevices().updateOne({ userId, deviceId }, { $pull: { pendingResets: { id } } })
}

/** Forgets the agent's resets asked for before `before`: one run since leaves them nothing to do. */
export async function retireAgentResets(
  userId: string,
  deviceId: string,
  agent: RemovableAgent,
  before: Date,
): Promise<void> {
  await agentDevices().updateOne(
    { userId, deviceId },
    { $pull: { pendingResets: { ...sameAgent(agent), at: { $lt: before } } } },
  )
}
