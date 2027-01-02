import { forgetAuthRefusal } from '@/lib/claude-code-preview/runtime-auth-refusal'
import { logError } from '@/lib/observability'

import { recordDeviceAccessChange } from './access-audit'
import { registryKey } from './agent-registry'
import { deviceOwner } from './box-access'
import { localRuntimeId } from './local-runtime/address'
import { LOCAL_AGENT_PROVIDERS } from './local-runtime/protocol'
import { hostResets, requestAgentReset } from './pending-resets'
import { agentDevices } from './store'

import type { DeviceAccessAuditEntry, DeviceAccessChanger, TeamAccess } from './access-audit'
import type { AgentSignIn, RegisteredAgent } from './agent-registry'
import type { LocalAgentProvider, RemovableAgent } from './local-runtime/protocol'
import type { AgentDevice } from './store'

type DeviceRef = Pick<AgentDevice, 'userId' | 'deviceId'>
type AgentRef = Pick<RegisteredAgent, 'provider' | 'instanceId'>
type Reset = typeof requestAgentReset

/** Who signed the agent in through Nuphos, ended or not. */
export function agentSignIn(
  device: Pick<AgentDevice, 'signIns'>,
  agent: AgentRef,
): AgentSignIn | undefined {
  return device.signIns?.find((entry) => entry.agent === registryKey(agent))
}

/**
 * Records who signed the agent in, replacing its record, ended or not: its host reset it first,
 * so it holds only this account. A newer record is kept over a late write; false then. A
 * sign-out records nothing: removing an API key can leave the account.
 */
export async function recordAgentSignIn(
  { userId, deviceId }: DeviceRef,
  agent: AgentRef,
  by: { userId: string; teamId: string; at: Date },
): Promise<boolean> {
  const key = registryKey(agent)
  const others = {
    $filter: { input: { $ifNull: ['$signIns', []] }, cond: { $ne: ['$$this.agent', key] } },
  }
  const entry: AgentSignIn = { agent: key, ...by }
  // A reset asked for before it, still waiting for a host that could not run it, would sign
  // this one out once that host can: the one it was for is gone already.
  const stale = {
    $and: [
      { $eq: [{ $ifNull: ['$$this.agent.instanceId', '$$this.agent.provider'] }, key] },
      { $lt: ['$$this.at', by.at] },
    ],
  }
  const { matchedCount } = await agentDevices().updateOne(
    { userId, deviceId, signIns: { $not: { $elemMatch: { agent: key, at: { $gt: by.at } } } } },
    [
      {
        $set: {
          signIns: { $concatArrays: [others, [{ $literal: entry }]] },
          pendingResets: {
            $filter: { input: { $ifNull: ['$pendingResets', []] }, cond: { $not: [stale] } },
          },
        },
      },
    ],
  )

  return matchedCount > 0
}

/** The agent a registry key names: a default agent by its provider, an added one by its id. */
const removable = (key: string): RemovableAgent =>
  (LOCAL_AGENT_PROVIDERS as readonly string[]).includes(key)
    ? { provider: key as LocalAgentProvider }
    : { instanceId: key }

const current = (device: Pick<AgentDevice, 'signIns'>) =>
  (device.signIns ?? []).filter((signIn) => !signIn.endedAt)

/**
 * Ends these sign-ins and has the computer reset their agents, now or once it can, so none
 * keeps the account. An ended agent runs nothing meanwhile, so this does not wait for its host.
 */
async function endSignIns(
  device: AgentDevice,
  ending: AgentSignIn[],
  by: { actorId: string; teamId: string },
  reset: Reset,
): Promise<void> {
  const { userId, deviceId } = device
  const endedAt = new Date()

  for (const { agent, at } of ending) {
    // This record only, and its agent reset only if it was: a sign-in recorded since is not
    // the one that went out of reach, and resetting would sign it out.
    const { matchedCount } = await agentDevices().updateOne(
      { userId, deviceId, signIns: { $elemMatch: { agent, at, endedAt: { $exists: false } } } },
      { $set: { 'signIns.$.endedAt': endedAt } },
    )

    if (matchedCount && hostResets(removable(agent), Boolean(device.box)))
      void reset({ userId, deviceId }, removable(agent), by).catch((error: unknown) => {
        logError('backend.device_agent_reset_failed', error, { deviceId, agent })
      })
  }
}

/**
 * Ends the sign-in that was checked, for one who lost managing it while signing in. A newer
 * sign-in recorded since, even by the same person from another team, is checked on its own.
 */
export async function endAgentSignIn(
  { userId, deviceId }: DeviceRef,
  agent: AgentRef,
  signer: Pick<AgentSignIn, 'userId' | 'teamId' | 'at'>,
  reset: Reset = requestAgentReset,
): Promise<void> {
  const device = await agentDevices().findOne({ userId, deviceId })
  const signIn = device ? agentSignIn(device, agent) : undefined

  if (
    device &&
    signIn &&
    !signIn.endedAt &&
    signIn.userId === signer.userId &&
    signIn.teamId === signer.teamId &&
    signIn.at.getTime() === signer.at.getTime()
  )
    await endSignIns(
      device,
      [signIn],
      { actorId: deviceOwner(device), teamId: signer.teamId },
      reset,
    )
}

/** Whether this access lets the member use the computer. */
const lets = (access: TeamAccess | null, userId: string): boolean =>
  Boolean(
    access &&
    (access.everyone || access.userIds.includes(userId) || access.managerIds.includes(userId)),
  )

/**
 * Ends the sign-ins of those a change to who may use a computer takes it from: made in that team,
 * by someone who could use it before and cannot now. Everyone else's stay, its owner's too.
 */
export async function endSignInsAfter(
  before: AgentDevice,
  entry: DeviceAccessAuditEntry,
  reset: Reset = requestAgentReset,
): Promise<void> {
  const { previous, next, teamId, actorUserId } = entry
  const owner = deviceOwner(before)
  const ending = current(before).filter(
    (signIn) =>
      signIn.teamId === teamId &&
      signIn.userId !== owner &&
      lets(previous, signIn.userId) &&
      !lets(next, signIn.userId),
  )

  await endSignIns(before, ending, { actorId: actorUserId, teamId }, reset)
}

/** Audits a change to a computer's access, then ends the sign-ins it puts out of reach. */
export async function recordAccessChange(
  before: AgentDevice,
  entry: DeviceAccessAuditEntry,
  reset: Reset = requestAgentReset,
): Promise<void> {
  await recordDeviceAccessChange(entry)
  await endSignInsAfter(before, entry, reset).catch((error: unknown) => {
    logError('backend.device_sign_in_end_failed', error, { deviceId: before.deviceId })
  })
}

/**
 * Someone left the team: ends the sign-ins they made from it on its cloud computers, which pass
 * on without them, and on computers shared with everyone in it, which name no one. Their own
 * computer stays theirs, and so do sign-ins they made from another team.
 */
export async function endSignInsOnLeave(
  teamId: string,
  userId: string,
  by: DeviceAccessChanger,
  reset: Reset = requestAgentReset,
): Promise<void> {
  const devices = await agentDevices()
    .find({
      $or: [{ access: { $elemMatch: { teamId, everyone: true } } }, { 'box.teamId': teamId }],
      $nor: [{ userId, box: { $exists: false } }],
      signIns: { $elemMatch: { userId, teamId, endedAt: { $exists: false } } },
    })
    .toArray()

  await Promise.all(
    devices.map((device) =>
      endSignIns(
        device,
        current(device).filter((signIn) => signIn.userId === userId && signIn.teamId === teamId),
        { actorId: by.actorUserId, teamId },
        reset,
      ),
    ),
  )
}

/**
 * Forgets who signed a default agent in on a person's own computer, once its owner signed it in
 * there with the agent's own CLI: it runs as them now. False when no such computer of theirs.
 */
export async function forgetOwnSignIn(
  userId: string,
  deviceId: string,
  provider: 'claude-code' | 'codex',
): Promise<boolean> {
  const { matchedCount } = await agentDevices().updateOne(
    { userId, deviceId, box: { $exists: false } },
    { $pull: { signIns: { agent: provider } } },
  )

  if (matchedCount > 0) await forgetAuthRefusal(localRuntimeId({ userId, deviceId, provider }))

  return matchedCount > 0
}
