import { parseLocalRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { AppError } from '@/lib/errors'

import { controlRegistry } from './agent-chat-registry'
import { reportedLocalAgent, resolveLocalRuntimeEndpoint } from './local-runtime-catalog'
import { OpenAbRpcError, shownErrorText } from './openab-acp-errors'
import { requireRuntimeInstance } from './runtime-catalog'
import { loginFrameReader } from './runtime-login-frames'
import { runtimeLabel, runtimeProvider } from './runtime-provider'

import type { RuntimeLoginFrame } from './runtime-login-step'
import type { RuntimeLoginDoc } from './runtime-login-store'
import type { OpenAbProvider } from './runtime-provider'
import type { TeamPreviewClient } from './team-openab-runtime'
import type { LocalRuntimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'

const CODEX_LOGIN_FAILED =
  'Sign-in did not complete. Retry and check device-code login in ChatGPT security settings.'
const CLAUDE_LOGIN_FAILED =
  'Sign-in did not complete. Start again and paste the whole code Claude shows you.'

/** Each provider's own advice when its sign-in fails without a reason of its own. */
export const LOGIN_FAILED: Record<OpenAbProvider, string> = {
  'claude-code': CLAUDE_LOGIN_FAILED,
  codex: CODEX_LOGIN_FAILED,
  grok: 'Sign-in did not complete. Start again and confirm the code on the xAI page.',
  antigravity:
    'Sign-in did not complete. Start again and paste the code or full callback address Google shows you, or check the key or project details you entered.',
  opencode: 'Sign-in did not complete. Start again and check the details you entered.',
  hermes: 'Sign-in did not complete. Start again and check the details you entered.',
  dsh: 'Sign-in did not complete. Start again and finish the sign-in, or check the API key if you entered one.',
  pi: 'Sign-in did not complete. Start again and finish the sign-in, or check the API key if you entered one.',
  cursor: 'Sign-in did not complete. Start again and approve the sign-in on the Cursor page.',
  codebuddy: 'Sign-in did not complete. Start again and approve the sign-in on the CodeBuddy page.',
  minimax: 'Sign-in did not complete. Start again and approve the sign-in on the MiniMax page.',
  copilot: 'Sign-in did not complete. Start again and enter the code on the GitHub page.',
  omp: 'Sign-in did not complete. Start again and finish the sign-in, or check the API key if you entered one.',
  custom:
    'This runtime has no sign-in in Nuphos. It starts with an empty home folder, so pass any key it needs as an environment variable in the computer settings.',
}

async function controlEndpoint(teamId: string, runtimeId: string, userId?: string) {
  // A computer's own runtime is reached over its tunnel; the agent there is the one
  // being signed in, so being signed out (or not listed yet) is no reason to refuse.
  if (parseLocalRuntimeId(runtimeId) && userId)
    return resolveLocalRuntimeEndpoint(teamId, runtimeId, userId, 'login')
  await requireRuntimeInstance(teamId, runtimeId, userId)

  throw new AppError(
    503,
    'runtime_login_unavailable',
    'Sign in on the computer that runs this agent.',
  )
}

/**
 * The runtime's own refusals say what an administrator has to change; anything else is
 * the transport, and its words are not ours to repeat.
 */
function runtimeLoginError(error: unknown): AppError {
  const code = error instanceof OpenAbRpcError ? error.code : undefined

  if (code === -32601)
    return new AppError(
      503,
      'runtime_login_unavailable',
      'This agent does not offer sign-in. Update it to an agent image that supports it, or sign in inside the container.',
    )
  if (code === -32003)
    return new AppError(
      503,
      'runtime_login_unavailable',
      'This agent rejected the operator credential. Rotate it in the agent settings.',
    )

  return new AppError(
    503,
    'runtime_login_interrupted',
    'The connection to your agent was interrupted before sign-in finished. Please try again.',
  )
}

/**
 * Drive the runtime's own device sign-in over the operator channel.
 *
 * The runtime installs the credential itself and reports only that it did, so the
 * frames carry a device code and nothing else. Each frame goes through
 * `loginFrameReader` as one NDJSON line, so its framing, size cap and fixed error
 * strings apply. The sign-in ends with the runtime's `exited` frame, or when `signal`
 * aborts it.
 */
export async function driveControlRuntimeLogin(
  client: Pick<TeamPreviewClient, 'runtimeLogin' | 'cancelRuntimeLogin' | 'onRuntimeLoginFrame'>,
  onFrame: (frame: RuntimeLoginFrame) => void,
  signal: AbortSignal,
  doc: RuntimeLoginDoc,
  failure = CODEX_LOGIN_FAILED,
  steps = false,
): Promise<void> {
  const read = loginFrameReader(onFrame, failure, steps)
  const exited = Promise.withResolvers<number>()

  exited.promise.catch(() => {})

  const stopReading = client.onRuntimeLoginFrame(doc.attemptId, (frame) => {
    // This channel is shared, so a frame from an abandoned attempt has to be dropped
    // rather than disconnect anyone.
    if (signal.aborted) return
    const { type, exitCode } = frame as { type?: unknown; exitCode?: unknown }

    if (type === 'exited') exited.resolve(typeof exitCode === 'number' ? exitCode : -1)
    else
      try {
        read(`${JSON.stringify(frame)}\n`)
      } catch (error) {
        exited.reject(error)
      }
  })
  const cancel = () => {
    const why: unknown = signal.reason

    // A computer that did not take the answer said why, and that is for the person to read.
    exited.reject(
      why instanceof OpenAbRpcError
        ? new AppError(422, 'runtime_login_refused', shownErrorText(why.message))
        : new Error('Runtime login cancelled'),
    )
    void client.cancelRuntimeLogin(doc.attemptId).catch(() => {
      /* The runtime ends the sign-in when this connection drops in any case. */
    })
  }

  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) throw new Error('Runtime login cancelled')
    const started = await client.runtimeLogin(doc.attemptId)

    // A runtime older than 0.1.2 answers only when the command exits.
    if (typeof started.exitCode === 'number') exited.resolve(started.exitCode)
    const exitCode = await exited.promise

    // -1 is the runtime (or this channel closing) stopping the command, not its verdict.
    if (exitCode < 0) throw new Error('Runtime login stopped')
    if (exitCode !== 0) throw new AppError(422, 'runtime_login_failed', failure)
  } catch (error) {
    if (error instanceof AppError) throw error
    throw runtimeLoginError(error)
  } finally {
    signal.removeEventListener('abort', cancel)
    stopReading()
  }
}

export type ControlLoginTarget = Awaited<ReturnType<typeof controlEndpoint>>

/** An agent added a moment ago is still starting: its sign-in waits for it, briefly, and any
 *  agent on a computer waits for as long as that computer is installing its CLI. */
export async function acquireStarting(
  teamId: string,
  endpoint: ControlLoginTarget,
  signal: AbortSignal,
  acquire: (
    teamId: string,
    endpoint: ControlLoginTarget,
  ) => Promise<Awaited<ReturnType<typeof controlRegistry.acquire>>> = controlRegistry.acquire,
  waitMs = 30_000,
  installing: () => Promise<boolean> = () => localAgentInstalling(endpoint.runtimeId),
  onInstalling?: () => void,
) {
  const local = parseLocalRuntimeId(endpoint.runtimeId ?? '')
  let deadline = Date.now() + (local?.instanceId !== undefined ? waitMs : 0)

  for (;;) {
    try {
      return await acquire(teamId, endpoint)
    } catch (error) {
      if (signal.aborted || !local) throw error
      if (await installing().catch(() => false)) {
        onInstalling?.()
        deadline = Date.now() + waitMs
      } else if (Date.now() >= deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/** The computer is installing the agent's CLI right now. */
async function localAgentInstalling(
  runtimeId: string | undefined,
  presence: Pick<LocalRuntimePresenceStore, 'get'> = runtimePresenceStore(),
): Promise<boolean> {
  const ref = runtimeId ? parseLocalRuntimeId(runtimeId) : undefined

  return (
    !!ref &&
    reportedLocalAgent((await presence.get(ref.userId, ref.deviceId))?.status, ref)?.cli
      .installing === true
  )
}

/**
 * A computer that answers but cannot start the agent reads as offline to its stream; when
 * the computer reports the agent's CLI missing, that is the reason to give instead.
 */
export async function localAgentNotInstalled(
  runtimeId: string | undefined,
  presence: Pick<LocalRuntimePresenceStore, 'get'> = runtimePresenceStore(),
): Promise<AppError | undefined> {
  const ref = runtimeId ? parseLocalRuntimeId(runtimeId) : undefined
  const agent =
    ref && reportedLocalAgent((await presence.get(ref.userId, ref.deviceId))?.status, ref)

  if (!ref || agent?.cli.installed !== false) return undefined
  if (agent.cli.probeError) return new AppError(409, 'runtime_not_installed', agent.cli.probeError)
  if (agent.cli.installError)
    return new AppError(
      409,
      'runtime_install_failed',
      `Couldn't install ${runtimeLabel(ref.provider)} on this runtime's computer: ${agent.cli.installError}`,
    )

  const name = runtimeLabel(ref.provider)

  return new AppError(
    409,
    'runtime_not_installed',
    `${name} isn't installed on this runtime's computer. Update Nuphos there so it can install ${name}, then try again.`,
  )
}

async function execControlRuntimeLogin(
  endpoint: ControlLoginTarget,
  onFrame: (frame: RuntimeLoginFrame) => void,
  signal: AbortSignal,
  doc: RuntimeLoginDoc,
): Promise<void> {
  // A computer without the agent's CLI answers, yet its agent never comes up: say so.
  let installing = false
  const client = await acquireStarting(
    doc.teamId,
    endpoint,
    signal,
    undefined,
    undefined,
    undefined,
    () => {
      if (!installing) onFrame({ type: 'installing' })
      installing = true
    },
  ).catch(async (error: unknown) => {
    throw (await localAgentNotInstalled(endpoint.runtimeId).catch(() => undefined)) ?? error
  })
  const provider = runtimeProvider(endpoint.provider)

  await driveControlRuntimeLogin(
    client,
    onFrame,
    signal,
    doc,
    LOGIN_FAILED[provider],
    [
      'antigravity',
      'opencode',
      'hermes',
      'dsh',
      'pi',
      'cursor',
      'codebuddy',
      'minimax',
      'copilot',
      'omp',
    ].includes(provider),
  )
}

async function sendControlRuntimeLoginInput(
  endpoint: ControlLoginTarget,
  doc: RuntimeLoginDoc,
  text: string,
): Promise<void> {
  const client = await controlRegistry.acquire(doc.teamId, endpoint)

  await client.runtimeLoginInput(doc.attemptId, text)
}

/**
 * The transport half of an external runtime's sign-in. `prepare` only locates the
 * operator channel — nobody provisioned this runtime, so there is nothing to create and
 * nothing to restart afterwards.
 */
export const controlLoginTransport = {
  prepare: (teamId: string, runtimeId: string, userId?: string): Promise<ControlLoginTarget> =>
    controlEndpoint(teamId, runtimeId, userId),
  exec: execControlRuntimeLogin,
  input: sendControlRuntimeLoginInput,
}
