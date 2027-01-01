import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { commitLocalAgentInstance } from '@/lib/agent/devices/local-runtime/instances'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { requireDeviceUse } from '@/lib/agent/devices/manage-access'
import { settleSignInRequests } from '@/lib/agent/sign-in-settle'
import { AppError } from '@/lib/errors'
import { isEnvelope } from '@/lib/identity/encryption'
import { assertOpensSettings } from '@/lib/team-encryption'

import { resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { OpenAbRpcError, shownErrorText } from './openab-acp-errors'
import { requireRuntimeInstance } from './runtime-catalog'
import { controlLoginTransport } from './runtime-login-control'
import { noteSignIn, resetBeforeSignIn } from './runtime-login-signer'
import { acceptsAnswer } from './runtime-login-step'
import {
  AUTHORIZATION_FIELDS,
  claimRuntimeLogin,
  openAnswer,
  publicLogin,
  readRuntimeLogin,
  runtimeLogins,
  submitLoginCode,
} from './runtime-login-store'

import type { SignerDeps } from './runtime-login-signer'
import type { RuntimeLoginFrame } from './runtime-login-step'
import type { UpdateFilter } from 'mongodb'
import type { RuntimeLoginDoc, RuntimeLoginStatus } from './runtime-login-store'

const running = new Map<string, AbortController>()

export type RuntimeLoginDeps<Target> = SignerDeps & {
  prepare: (teamId: string, runtimeId: string, userId?: string) => Promise<Target>
  exec: (
    target: Target,
    onFrame: (frame: RuntimeLoginFrame) => void,
    signal: AbortSignal,
    doc: RuntimeLoginDoc,
  ) => Promise<void>
  /** Hands the running sign-in a line the user pasted, for a flow that needs one. */
  input?: (target: Target, doc: RuntimeLoginDoc, text: string) => Promise<void>
  /** Keeps an added agent once it is signed in; defaults to its computer's host. */
  commit?: (doc: RuntimeLoginDoc) => Promise<void>
}

/** Managed, self-hosted and local runtimes own their sign-in (a local one over its
 *  computer's tunnel, into the runtime's own config dir); a development runtime is
 *  signed in where it runs. Only those who manage a computer sign its agents in or out. */
async function requireLocalLoginAccess(teamId: string, runtimeId: string, userId?: string) {
  const ref = parseLocalRuntimeId(runtimeId)

  if (ref) {
    if (!userId) throw new AppError(404, 'runtime_not_found', 'Agent is not available')
    const device = await requireDeviceUse(userId, teamId, ref.deviceId)

    if (device.userId !== ref.userId)
      throw new AppError(404, 'runtime_not_found', 'Agent is not available')
  }
}

export async function requireLoginInstance(
  teamId: string,
  runtimeId: string,
  userId?: string,
): Promise<void> {
  // A computer's agent is reached through its tunnel, so one added a moment ago and
  // still signing in for the first time is found too, though nothing lists it yet.
  if (parseLocalRuntimeId(runtimeId)) {
    if (!userId) throw new AppError(404, 'runtime_not_found', 'Agent is not available')
    await resolveLocalRuntimeEndpoint(teamId, runtimeId, userId, 'login')

    return
  }
  const instance = await requireRuntimeInstance(teamId, runtimeId, userId)

  if (instance.kind !== 'local')
    throw new AppError(
      400,
      'runtime_login_unavailable',
      'Sign in on the host that manages this agent',
    )
}

/** Tells a computer's host its agent signed in; an older host refuses this for its own agent. */
async function commitSignedInAgent(doc: RuntimeLoginDoc): Promise<void> {
  const ref = parseLocalRuntimeId(doc.runtimeId)

  if (!ref || !doc.userId) return
  await commitLocalAgentInstance(
    { userId: ref.userId, actorId: doc.userId, deviceId: ref.deviceId, teamId: doc.teamId },
    ref.instanceId ? { instanceId: ref.instanceId } : { provider: ref.provider },
  ).catch((error: Error) => (ref.instanceId ? Promise.reject(error) : undefined))
}

/** All callbacks are fenced by the attempt ID, including cross-replica cancellation. */
export async function performRuntimeLogin<Target>(
  doc: RuntimeLoginDoc,
  deps: RuntimeLoginDeps<Target>,
): Promise<void> {
  const controller = new AbortController()

  running.set(doc.attemptId, controller)
  const filter = { _id: doc._id, attemptId: doc.attemptId }
  const timeout = setTimeout(
    () => {
      controller.abort()
    },
    Math.max(0, doc.expiresAt.getTime() - Date.now()),
  )
  let target: Target | undefined
  // A code may be submitted to any replica; the one driving the sign-in collects it.
  const deliverCode = async (sealed: string) => {
    if (target === undefined || !deps.input) return
    const taken = await runtimeLogins().updateOne(
      { ...filter, pendingCode: sealed },
      { $unset: { pendingCode: '' } },
    )

    if (taken.matchedCount) await deps.input(target, doc, openAnswer(doc.attemptId, sealed))
  }
  const cancelled = setInterval(() => {
    void runtimeLogins()
      .findOne(filter)
      .then(async (current) => {
        if (!current || current.state === 'cancelled') controller.abort()
        else if (current.pendingCode) await deliverCode(current.pendingCode)
      })
      .catch((error: unknown) => {
        controller.abort(error)
      })
  }, 2_000)

  try {
    target = await deps.prepare(doc.teamId, doc.runtimeId, doc.userId)

    if (controller.signal.aborted) throw new Error('Sign-in cancelled')
    // `signedOut`: the runtime removed its API key, as asked.
    let finished: 'authenticated' | 'signedOut' | undefined
    let signedInAt = new Date()
    let updates = Promise.resolve()
    let updateFailed = false

    await deps.exec(
      target,
      (frame) => {
        if (frame.type === 'authenticated') signedInAt = new Date()
        if (frame.type === 'authenticated' || frame.type === 'signedOut') finished = frame.type
        else if (frame.type === 'error')
          throw new AppError(422, 'runtime_login_failed', frame.message)
        else {
          // Each step replaces the one before it and takes a fresh answer.
          const update: UpdateFilter<RuntimeLoginDoc> =
            frame.type === 'installing'
              ? { $set: { installing: true as const } }
              : frame.type === 'step'
                ? {
                    $set: { state: 'awaiting_authorization' as const, step: frame.step },
                    $unset: { codeSubmitted: '' as const },
                  }
                : {
                    $set: {
                      state: 'awaiting_authorization' as const,
                      ...(frame.type === 'authorize'
                        ? { authorizationUrl: frame.url }
                        : { verificationUri: frame.verificationUri, userCode: frame.userCode }),
                    },
                    // A page after a question (Antigravity asks how to sign in first) replaces it
                    // and takes a fresh answer, so the question's answer no longer counts as sent.
                    $unset: { step: '' as const, codeSubmitted: '' as const },
                  }

          updates = updates
            .then(async () => {
              await runtimeLogins().updateOne(
                { ...filter, state: { $in: ['starting', 'awaiting_authorization'] } },
                update,
              )
            })
            .catch(() => {
              updateFailed = true
              controller.abort()
            })
        }
      },
      controller.signal,
      doc,
    )
    await updates
    if (!finished || updateFailed || controller.signal.aborted)
      throw new Error('Sign-in did not complete')
    const signedOut = finished === 'signedOut'

    // The runtime has installed the account by now, so who signed it in is kept even if this
    // attempt is cancelled or fails to keep the agent below.
    if (!signedOut) await noteSignIn(doc, signedInAt, deps)
    // Connected keeps the agent, listed at once; a removed API key keeps and runs nothing.
    if (!signedOut) await (deps.commit ?? commitSignedInAgent)(doc)
    // The runtime installed the credential itself, so it is already in use.
    const connected = await runtimeLogins().updateOne(
      {
        ...filter,
        state: { $in: ['starting', 'awaiting_authorization'] },
        expiresAt: { $gt: new Date() },
      },
      { $set: { state: signedOut ? 'signed_out' : 'connected' }, $unset: AUTHORIZATION_FIELDS },
    )

    // Whoever asked for this sign-in gets their held message run.
    if (connected.matchedCount && !signedOut) await settleSignInRequests(doc.teamId, doc.runtimeId)
  } catch (error) {
    // A computer that did not take the answer ended the sign-in, and said why.
    await runtimeLogins().updateOne(
      { ...filter, state: { $in: ['starting', 'awaiting_authorization'] } },
      {
        $set: {
          state: 'failed',
          error:
            error instanceof AppError
              ? error.message
              : controller.signal.reason instanceof OpenAbRpcError
                ? shownErrorText(controller.signal.reason.message)
                : 'Sign-in could not complete. Retry, and check that the agent is running.',
        },
        $unset: AUTHORIZATION_FIELDS,
      },
    )
  } finally {
    clearTimeout(timeout)
    clearInterval(cancelled)
    controller.abort()
    running.delete(doc.attemptId)
  }
}

export async function startRuntimeLogin(
  teamId: string,
  runtimeId: string,
  userId: string,
): Promise<RuntimeLoginStatus> {
  await requireLoginInstance(teamId, runtimeId, userId)
  await resetBeforeSignIn(teamId, runtimeId, userId)
  const doc = await claimRuntimeLogin(teamId, runtimeId, userId)

  void performRuntimeLogin(doc, controlLoginTransport).catch(() => {
    /* Expiry bounds recovery after a database outage. */
  })

  return publicLogin(doc)
}

export async function cancelRuntimeLogin(
  teamId: string,
  runtimeId: string,
  userId: string,
  attemptId: string,
): Promise<void> {
  await requireLocalLoginAccess(teamId, runtimeId, userId)
  const doc = await readRuntimeLogin(teamId, runtimeId, userId)

  if (doc.attemptId !== attemptId)
    throw new AppError(404, 'runtime_login_not_found', 'This sign-in attempt has ended')
  const result = await runtimeLogins().updateOne(
    { _id: doc._id, attemptId, state: { $in: ['starting', 'awaiting_authorization'] } },
    {
      $set: { state: 'cancelled' },
      $unset: AUTHORIZATION_FIELDS,
    },
  )

  if (result.matchedCount) running.get(attemptId)?.abort()
}

export async function submitRuntimeLoginCode(
  teamId: string,
  runtimeId: string,
  userId: string,
  attemptId: string,
  code: string,
): Promise<RuntimeLoginStatus> {
  await requireLoginInstance(teamId, runtimeId, userId)
  const ref = parseLocalRuntimeId(runtimeId)

  if (ref && isEnvelope(code))
    assertOpensSettings((await runtimePresenceStore().get(ref.userId, ref.deviceId))?.status)
  const doc = await readRuntimeLogin(teamId, runtimeId, userId)

  if (doc.attemptId !== attemptId)
    throw new AppError(404, 'runtime_login_not_found', 'This sign-in attempt has ended')
  if (!acceptsAnswer(doc, code))
    throw new AppError(
      400,
      'runtime_login_invalid_code',
      doc.step?.kind === 'choose'
        ? 'Pick one of the options shown'
        : 'Paste the whole code or address the sign-in page shows',
    )

  return submitLoginCode(doc, code)
}
