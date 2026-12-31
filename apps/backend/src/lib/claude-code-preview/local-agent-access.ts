import { agentSignIn } from '@/lib/agent/devices/agent-sign-ins'
import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { requireDeviceUse } from '@/lib/agent/devices/manage-access'
import { agentDevices } from '@/lib/agent/devices/store'
import { AppError } from '@/lib/errors'

import { signInRefusedRuntimes } from './runtime-auth-refusal'
import { runtimeLabel } from './runtime-provider'

import type { RegisteredAgent } from '@/lib/agent/devices/agent-registry'
import type { DeviceAccessDeps } from '@/lib/agent/devices/box-access'
import type { LocalAgentRef } from '@/lib/agent/devices/local-runtime/address'
import type { AgentDevice } from '@/lib/agent/devices/store'

/**
 * The computer, when the actor may reach this agent for `purpose`: any of them takes using the
 * computer; running or steering it also takes a sign-in that is still current.
 * Other control (stopping or checking a turn) takes only using it, so a turn running when its
 * sign-in ended can still be stopped.
 */
export async function requireLocalAgentAccess(
  userId: string,
  teamId: string,
  ref: LocalAgentRef,
  purpose: 'transport' | 'steer' | 'control' | 'login',
  access: DeviceAccessDeps,
): Promise<AgentDevice> {
  const device = await requireDeviceUse(userId, teamId, ref.deviceId, access)

  if ((purpose === 'transport' || purpose === 'steer') && agentSignIn(device, ref)?.endedAt)
    throw new AppError(
      409,
      'runtime_login_required',
      `Whoever signed in ${runtimeLabel(ref.provider)} on this computer no longer has access to it. Anyone who can use the computer can sign it in again.`,
    )

  return device
}

/** Whether a computer's agent is signed in; false once its sign-in ended (agent-sign-ins). */
export type LocalAgentSignIn = {
  signedIn: boolean | null
  /** Who signed it in through Nuphos, while it is signed in. */
  signedInBy?: { userId: string; at: string }
  /** Its sign-in ended: a new sign-in renews it, through Nuphos or, for a default agent on its
   * owner's own computer, the CLI's own (forgetOwnSignIn). */
  signInEnded?: true
  /** The provider refused its last turn's sign-in, though the CLI may still report it: a turn
   * that runs or a new sign-in clears this, so one can still be sent. */
  signInRefused?: true
}

/** Whether the agent is signed in, and as whom when that was done through Nuphos. */
export function localAgentSignIn(
  device: AgentDevice,
  agent: Pick<RegisteredAgent, 'provider' | 'instanceId'>,
  reported: boolean | null,
  refused = false,
): LocalAgentSignIn {
  const signIn = agentSignIn(device, agent)

  if (signIn?.endedAt) return { signedIn: false, signInEnded: true }

  return {
    signedIn: reported,
    ...(signIn && reported
      ? { signedInBy: { userId: signIn.userId, at: signIn.at.toISOString() } }
      : {}),
    // `signedIn` stays as reported: nothing that reads it may stop the turn that would clear this.
    ...(refused && reported !== false ? { signInRefused: true as const } : {}),
  }
}

export type LocalStatusDeps = { ended?: (ref: LocalAgentRef) => Promise<boolean> }

/** Whether a sign-in of this computer's agent has ended, or was refused. */
async function localSignInEnded(ref: LocalAgentRef): Promise<boolean> {
  const device = await agentDevices().findOne(
    { userId: ref.userId, deviceId: ref.deviceId },
    { projection: { signIns: 1 } },
  )

  if (device && agentSignIn(device, ref)?.endedAt) return true
  const runtimeId = localRuntimeId(ref)

  return (await signInRefusedRuntimes([runtimeId])).has(runtimeId)
}

/**
 * Whether the agent reads signed in, as a sign-in request checks it: its CLI stays logged in
 * once its sign-in ended or was refused, but runs nothing until a new one.
 */
export async function cliSignedIn(
  ref: LocalAgentRef,
  loggedIn: boolean | null | undefined,
  { ended = localSignInEnded }: LocalStatusDeps = {},
): Promise<boolean | null | undefined> {
  return loggedIn && (await ended(ref)) ? false : loggedIn
}
