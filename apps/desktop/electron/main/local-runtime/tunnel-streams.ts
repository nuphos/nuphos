import { plainTool, sealedTool } from '../../vault/tool-streams.ts'

import type { LocalAgentProvider } from './agent-cli.ts'
import type { RuntimeTaskActivity } from './sleep-prevention.ts'
import type {
  LocalRuntimeTunnelStatus,
  OpenFrame,
  StreamPurpose,
  TunnelPurpose,
} from './tunnel-protocol.ts'
import type { DeviceMetrics } from '../../../src/api/device-types.ts'
import type { SealedTeams } from '../../vault/sealed-teams.ts'

export type SocketEvent = { data?: unknown; code?: number }
export type SocketLike = {
  readonly readyState: number
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
  terminate?(): void
  /** Counts bytes as they arrive, where the socket can tell; a message raises no event until complete. */
  bytesReceived?(): number | undefined
  addEventListener(type: string, listener: (event: SocketEvent) => void): void
}
export type TunnelClientDeps = {
  /** Opens the backend tunnel as the signed-in user; `reclaim` only takes a free computer. */
  connectBackend: (reclaim: boolean) => SocketLike
  /** Opens one ACP WebSocket to that agent's loopback openab with the key for `purpose`. */
  connectRuntime: (
    purpose: TunnelPurpose,
    provider: LocalAgentProvider,
    instanceId?: string,
    /** The team the backend opens it for. */
    teamId?: string,
  ) => SocketLike | null
  /** The encrypted teams this computer works for, whose tool calls it opens. */
  sealedTeams?: SealedTeams
  instances?: (request: unknown) => Promise<unknown>
  connectFile?: (instanceId?: string) => SocketLike | null
  connectAttachments?: (instanceId?: string) => SocketLike | null
  connectTerminal?: () => SocketLike
  connectExec?: () => SocketLike
  connectUpload?: () => SocketLike
  connectDownload?: () => SocketLike
  /** Computer Use, only where the Codex App can provide it. */
  connectCua?: () => SocketLike
  connectBrowser?: () => SocketLike
  /** A phone watching one of a conversation's dock browser tabs (`browser-view.ts`). */
  connectBrowserView?: () => SocketLike
  connectVnc?: () => SocketLike
  activity?: RuntimeTaskActivity
  sampleMetrics?: () => Promise<DeviceMetrics | null>
  status: () => LocalRuntimeTunnelStatus
  /**
   * `connected` is exactly whether Nuphos holds this computer's tunnel right now; `revoked`, that
   * the backend disconnected this computer and it stopped dialing.
   */
  onChange?: (connected: boolean, superseded: boolean, revoked?: boolean) => void
  /** The backend revoked this computer's credential; the tunnel stays down. */
  onRevoked?: () => void
}

/** Local tools stay separate from an agent's transport and control connection. */
export function connectLocalStream(
  deps: TunnelClientDeps,
  purpose: Exclude<StreamPurpose, 'transport' | 'control' | 'instances'>,
  { instanceId, teamId, e2e }: Pick<OpenFrame, 'instanceId' | 'teamId' | 'e2e'>,
) {
  if (e2e && !deps.sealedTeams) return undefined
  const connectors = {
    terminal: deps.connectTerminal,
    file: deps.connectFile,
    attachments: deps.connectAttachments,
    exec: deps.connectExec,
    upload: deps.connectUpload,
    download: deps.connectDownload,
    cua: deps.connectCua,
    browser: deps.connectBrowser,
    browserView: deps.connectBrowserView,
    vnc: deps.connectVnc,
  }

  const stream = connectors[purpose]?.(instanceId)

  if (!stream) return undefined

  return e2e && deps.sealedTeams
    ? sealedTool(stream, purpose, e2e, deps.sealedTeams)
    : plainTool(stream, purpose, teamId, deps.sealedTeams)
}

/**
 * `reconnecting` is every drop the tunnel redials by itself; `superseded` waits for the other app
 * on this computer to let go; `revoked` was disconnected from Nuphos and does not dial again.
 */
export type LocalConnection = 'online' | 'reconnecting' | 'superseded' | 'revoked'

export function connectionOf(
  online: boolean,
  superseded: boolean,
  revoked: boolean,
): LocalConnection {
  if (online) return 'online'
  if (revoked) return 'revoked'

  return superseded ? 'superseded' : 'reconnecting'
}

/**
 * Calls `ended` when the socket closes, with the close code. Node 22 before 22.24 fires no
 * `close` when the handshake fails, only `error` on the unopened socket, so that ends it too:
 * `ended` can run twice and must ignore the second call.
 */
export function onSocketEnd(socket: SocketLike, ended: (code?: number) => void): void {
  socket.addEventListener('close', (event) => ended(event.code))
  socket.addEventListener('error', () => {
    if (socket.readyState === 0) ended()
  })
}
