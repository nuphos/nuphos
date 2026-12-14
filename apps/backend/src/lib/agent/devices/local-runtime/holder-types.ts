import type { BoxMetrics } from '../metrics-schema'
import type { TunnelBus } from './bus'
import type { LocalRuntimePresenceStore } from './presence'
import type { BackendFrame, LocalRuntimeStatus } from './protocol'
import type { RequestOrigin } from '@/lib/request-origin'

export type TunnelConnection = {
  send(frame: BackendFrame): void
  close(code: number, reason: string): void
  /** The most bytes ever still waiting to go out when another frame was sent. */
  backlog?(): number
}

export type TunnelHolderDeps = {
  bus: TunnelBus
  presence: LocalRuntimePresenceStore
  isMember: (userId: string, teamId: string) => Promise<boolean>
  heartbeatMs?: number
  idleTimeoutMs?: number
  /** How long the holder's own bus pings may go unanswered before its subscription counts as dead. */
  channelTimeoutMs?: number
  /** Keeps the agents a report shows signed in listed while the computer is offline. */
  recordAgents?: (
    userId: string,
    deviceId: string,
    status: LocalRuntimeStatus,
    from?: RequestOrigin,
  ) => Promise<void>
  /** Told when the tunnel opens and when it ends, however it ends; it may not throw. */
  connectionChanged?: (userId: string, deviceId: string, online: boolean) => void
  /** Told once a tunnel has stayed up and answering for a few heartbeats; it may not throw. */
  connectionSteady?: (userId: string, deviceId: string) => void
  recordMetrics?: (userId: string, deviceId: string, metrics: BoxMetrics) => void
  /** Whether what this tunnel signed in with is still good; false closes it. */
  signedIn?: () => Promise<boolean>
}

export type RuntimeTunnel = {
  receive(raw: string | Buffer): void
  /** The socket closed, with the WebSocket close code and reason when known. */
  closed(code?: number, reason?: string): void
}
