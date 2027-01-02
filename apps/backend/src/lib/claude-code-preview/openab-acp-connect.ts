import { AppError } from '@/lib/errors'

import { isLocalRuntimeUrl, parseLocalRuntimeUrl } from '../agent/devices/local-runtime/address.ts'
import { openLocalRuntimeSocket } from '../agent/devices/local-runtime/socket.ts'

import { connectionFailureMessage } from './openab-acp-errors.ts'

import type { AcpSocket, OpenAbAcpClientOptions, SocketFactory } from './openab-acp-session.ts'

type SocketEvent = { code?: number; message?: string; reason?: string }

export type OpenAbAcpConnection = {
  socket: AcpSocket
  callTimeoutMs: number
  promptTimeoutMs: number
  promptProgressTimeoutMs: number
  promptFirstOutputTimeoutMs: number
  retireGraceMs: number
}

const defaultSocketFactory: SocketFactory = (url, protocols) =>
  isLocalRuntimeUrl(url) ? openLocalRuntimeSocket(url, protocols) : new WebSocket(url, protocols)
const DEFAULT_CONNECT_TIMEOUT_MS = 15_000
const DEFAULT_CALL_TIMEOUT_MS = 30_000
// Re-armed by every session/update, heartbeats included; catches a dead socket
// or runtime and matches the gateway's idle default.
const DEFAULT_PROMPT_TIMEOUT_MS = 180_000
// Re-armed only by turn progress. openab's pool abandons a prompt after
// prompt_hard_timeout_secs (30 min) without agent activity, plus hung_grace_secs
// (120s); this sits just above so openab's own cancel acts first when it can.
const DEFAULT_PROMPT_PROGRESS_TIMEOUT_MS = 32 * 60_000
// Until the first model output (text, reasoning or a tool call). An agent whose
// model provider takes the request and never answers sends nothing, and would
// otherwise hang for the whole progress window (#4859). Loose on purpose, as a
// legitimate turn may think silently for minutes; tighten from agent.chat.first_output.
const DEFAULT_PROMPT_FIRST_OUTPUT_TIMEOUT_MS = 15 * 60_000
const DEFAULT_RETIRE_GRACE_MS = 30_000

/** The agent host did not take the connection: it is down, restarting or out of reach. */
export class OpenAbConnectError extends Error {}

/** The agent host is away: its computer offline, or the host did not take the connection. */
export const agentHostAway = (error: unknown) =>
  error instanceof OpenAbConnectError ||
  (error instanceof AppError && error.code === 'runtime_offline')

/**
 * A computer's tunnel ends a stream with 1006 when the computer is offline or
 * drops: an expected state the person can fix, not a server fault. Its cause is
 * already logged by the tunnel (tunnel_closed, stream_failed).
 */
function connectionFailure(url: string, event: SocketEvent): Error {
  if (isLocalRuntimeUrl(url) && event.code === 1006)
    return new AppError(
      409,
      'runtime_offline',
      'The computer running this agent is offline. Open Nuphos on it with the local agent turned on.',
      // No runtimeId: that would make the failed turn queue for the computer (queueForOfflineComputer).
      {
        deviceId: parseLocalRuntimeUrl(url)?.deviceId,
        // The computer answered: that agent is not running there (tunnel-client.ts).
        ...(event.reason === 'The local runtime is not running' && { agentStopped: true }),
      },
    )

  return new OpenAbConnectError(connectionFailureMessage(event))
}

export async function connectOpenAbAcpSocket(
  options: OpenAbAcpClientOptions,
): Promise<OpenAbAcpConnection> {
  const url = options.tunnelUrl ?? options.url
  const socket = (options.socketFactory ?? defaultSocketFactory)(url, [
    `openab.bearer.${options.authKey}`,
    'acp.v1',
  ])

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      socket.close()
      reject(new OpenAbConnectError('OpenAB ACP connection timed out'))
    }, options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS)
    const onOpen = () => {
      cleanup()
      resolve()
    }
    const onFailure = (event: SocketEvent) => {
      cleanup()
      reject(connectionFailure(url, event))
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('error', onFailure)
      socket.removeEventListener('close', onFailure)
    }

    socket.addEventListener('open', onOpen)
    socket.addEventListener('error', onFailure)
    socket.addEventListener('close', onFailure)
  })

  return {
    socket,
    callTimeoutMs: options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS,
    promptTimeoutMs: options.promptTimeoutMs ?? DEFAULT_PROMPT_TIMEOUT_MS,
    promptProgressTimeoutMs: options.promptProgressTimeoutMs ?? DEFAULT_PROMPT_PROGRESS_TIMEOUT_MS,
    promptFirstOutputTimeoutMs:
      options.promptFirstOutputTimeoutMs ?? DEFAULT_PROMPT_FIRST_OUTPUT_TIMEOUT_MS,
    retireGraceMs: options.retireGraceMs ?? DEFAULT_RETIRE_GRACE_MS,
  }
}
