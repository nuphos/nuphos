import { randomUUID } from 'node:crypto'

import { logEvent } from '@/lib/observability'

import { reportedAgentsKey } from '../agent-registry'

import { hear } from './bus'
import { heldTunnels } from './held-tunnels'
import { RUNTIME_PRESENCE_HEARTBEAT_MS, publishAtOnce } from './presence'
import { ACCESS_REMOVED_REASON, desktopFrameSchema, holderChannel } from './protocol'
import { signInCheck } from './sign-in-check'
import { parseFrame, streamRelay } from './stream-relay'
import { UNSEALED, UNSEALED_REASON } from './tunnel-purpose'

import type { RuntimeTunnel, TunnelConnection, TunnelHolderDeps } from './holder-types'
import type { BoxMetrics } from '../metrics-schema'
import type { HolderMessage, LocalRuntimeStatus } from './protocol'

export type { RuntimeTunnel, TunnelConnection, TunnelHolderDeps } from './holder-types'
export { closeTunnelsForRestart, connectedComputerCount } from './held-tunnels'

const DEFAULT_IDLE_TIMEOUT_MS = 15_000
const DEFAULT_CHANNEL_TIMEOUT_MS = 60_000

export const TUNNEL_CLOSE_SUPERSEDED = 4000
export const TUNNEL_CLOSE_IDLE = 4001
export const TUNNEL_CLOSE_REVOKED = 4003

/**
 * Holds one desktop's reverse tunnel on this replica. Streams opened from any
 * replica arrive on the device's holder channel; frames for a stream go back on
 * that stream's own channel, so the replica running the conversation never
 * needs to reach the computer.
 */
export async function attachRuntimeTunnel(
  userId: string,
  deviceId: string,
  connection: TunnelConnection,
  deps: TunnelHolderDeps,
  /** The app holding this tunnel, from `x-atlas-client`; recorded on its presence. */
  client?: string,
): Promise<RuntimeTunnel> {
  const conn = randomUUID()
  const streams = new Map<string, { actorId: string; teamId: string; purpose: string }>() // who opened it, in which team, for what
  const channel = holderChannel(userId, deviceId)
  const ids = { user_id: userId, device_id: deviceId }
  let status: LocalRuntimeStatus | undefined
  let recorded: string | undefined
  let recording: Promise<unknown> | undefined
  let metrics: BoxMetrics | undefined
  let metricsReceivedAt: number | undefined
  const heartbeatMs = deps.heartbeatMs ?? RUNTIME_PRESENCE_HEARTBEAT_MS
  let lastFrameAt = Date.now()
  let lastEchoAt = lastFrameAt
  let presenceAt = 0
  let steadyAt = Infinity // When this tunnel counts as steady, until it is told so once.
  let ended = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let unsubscribe = () => {}
  const { toStream, toComputer, usedAt } = streamRelay(deps.bus, streams, connection)
  const current = () => ({
    conn,
    // Fixed for the life of this tunnel: what opened it, not what it reports.
    ...(client ? { client } : {}),
    ...(status ? { status } : {}),
    ...(metrics ? { metrics, metricsReceivedAt } : {}),
    usedAt: usedAt(),
    seenAt: Date.now(),
  })
  // The computer moves here on this tunnel's first frame; until then the old one serves (#3366).
  let claimed: Promise<unknown> | undefined
  const claim = () => {
    claimed = deps.presence.claim(userId, deviceId, conn, current()).then(async (previous) => {
      if (previous)
        await deps.bus.publish(
          channel,
          JSON.stringify({ t: 'supersede', conn, previous } satisfies HolderMessage),
        )
      if (ended) return
      deps.connectionChanged?.(userId, deviceId, true)
      steadyAt = Date.now() + 3 * heartbeatMs
    })

    return claimed
  }
  const refreshPresence = () =>
    (claimed ? deps.presence.put(userId, deviceId, current()) : claim())
      .then((updated) => {
        if (updated === false) shut(TUNNEL_CLOSE_IDLE, 'Device presence expired')
      })
      .catch(() => shut(TUNNEL_CLOSE_IDLE, 'Device presence unavailable'))

  // Any frame shows the computer is alive. A pong queued behind data arrives late,
  // so pongs alone would read a busy tunnel as silent.
  const sawFrame = () => {
    lastFrameAt = Date.now()
    if (lastFrameAt - presenceAt < heartbeatMs) return
    presenceAt = lastFrameAt
    void refreshPresence()
  }

  const end = () => {
    if (ended) return
    ended = true
    heldTunnels.delete(shut)
    clearInterval(heartbeat)
    heartbeat = undefined
    unsubscribe()
    for (const s of streams.keys())
      void toStream(s, { t: 'close', reason: 'The computer running this agent disconnected' })
    streams.clear()
    if (!claimed) return
    void deps.presence.clear(userId, deviceId, conn).catch(() => {})
    deps.connectionChanged?.(userId, deviceId, false)
  }
  // Every close is logged once with its reason, whichever side ended the tunnel, and the teams
  // whose streams it cut: a computer is in no team. Joined, since LogQL `| json` skips arrays.
  const cut = () => [...new Set([...streams.values()].map((s) => s.teamId))].join(',') || undefined
  const own = () => ({ team_ids: cut(), max_buffered_bytes: connection.backlog?.() })
  const logClosed = (code: number | undefined, reason: string, extra?: Record<string, unknown>) =>
    logEvent('info', 'agent.local_runtime.tunnel_closed', { ...ids, code, reason, ...extra })
  const shut = (code: number, reason: string) => {
    if (ended) return
    logClosed(code, reason, own())
    end()
    connection.close(code, reason)
  }
  const signIn = signInCheck(deps.signedIn, () => shut(TUNNEL_CLOSE_REVOKED, 'Signed out'))

  const openStream = async (message: Extract<HolderMessage, { t: 'open' }>) => {
    // The person acting must still be in the team; the owner's membership is irrelevant.
    const allowed = await deps.isMember(message.actorId, message.teamId).catch(() => false)

    if (ended) return
    if (!allowed) {
      await toStream(message.s, { t: 'close', reason: 'You are not in this team' })

      return
    }
    streams.set(message.s, message)
    const { s, purpose, provider, instanceId, teamId, e2e } = message

    connection.send({ t: 'open', s, purpose, provider, instanceId, teamId, binary: true, e2e })
  }

  const onHolderMessage = (message: HolderMessage | undefined) => {
    if (!message || ended) return
    switch (message.t) {
      case 'supersede':
        if (message.previous ? message.previous !== conn : message.conn === conn) return

        return shut(TUNNEL_CLOSE_SUPERSEDED, 'Another connection took over this computer')
      case 'revoke':
        return shut(TUNNEL_CLOSE_REVOKED, 'This computer was disconnected from Nuphos')
      case 'recheck':
        return signIn.check()
      case 'revoke-actor':
        for (const [s, { actorId, teamId, purpose }] of streams)
          if (
            (message.teamId ?? teamId) === teamId &&
            (message.actorId ? actorId === message.actorId : UNSEALED.has(purpose))
          ) {
            streams.delete(s)
            connection.send({ t: 'close', s })
            const reason = message.actorId ? ACCESS_REMOVED_REASON : UNSEALED_REASON

            void toStream(s, { t: 'close', code: 4003, reason })
          }

        return
      case 'ping':
        if (message.conn === conn) lastEchoAt = Date.now()

        return
      case 'metrics':
        if (message.conn === conn && Number.isFinite(message.leaseMs)) {
          const leaseMs = Math.min(12_000, Math.max(0, message.leaseMs))

          connection.send({ t: 'metrics', leaseMs })
        }

        return
      case 'open':
        if (message.conn === conn) void openStream(message)

        return
      case 'data':
        // Another tunnel of this computer hears it too and must not call it lost.
        if (!message.conn || message.conn === conn) toComputer(message.s, message.d)

        return
      case 'close':
        if (streams.delete(message.s)) connection.send({ t: 'close', s: message.s })
    }
  }

  unsubscribe = await hear(deps.bus, channel, conn, onHolderMessage)
  // The computer is pinged directly, so a slow Redis never reads as a dead computer. The bus
  // ping only checks this replica's subscription, which carries every stream, with a long window.
  heartbeat = setInterval(() => {
    if (Date.now() - lastFrameAt > (deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS))
      return shut(TUNNEL_CLOSE_IDLE, 'No frames from the computer')
    if (Date.now() - lastEchoAt > (deps.channelTimeoutMs ?? DEFAULT_CHANNEL_TIMEOUT_MS)) {
      // Only this tunnel ends; the bus replaces the shared subscription only if it is deaf too.
      deps.bus.reconnect?.()

      return shut(TUNNEL_CLOSE_IDLE, 'Device channel unavailable')
    }
    // A dark wake's tunnel falls silent in seconds; only one still answering can run agents.
    if (Date.now() >= steadyAt && Date.now() - lastFrameAt < 2 * heartbeatMs) {
      steadyAt = Infinity
      deps.connectionSteady?.(userId, deviceId)
    }
    signIn.due()
    // Saying how often lets the computer time out a silent tunnel in step with these pings.
    connection.send({ t: 'ping', every: heartbeatMs })
    void deps.bus
      .publish(channel, JSON.stringify({ t: 'ping', conn } satisfies HolderMessage))
      .catch(() => {})
  }, heartbeatMs)

  logEvent('info', 'agent.local_runtime.tunnel_opened', { ...ids, client })
  heldTunnels.add(shut)

  return {
    receive(raw) {
      if (ended) return
      const parsed = desktopFrameSchema.safeParse(parseFrame(raw))

      if (!parsed.success) {
        // Paths only: the frame is the computer's own data.
        logEvent('warn', 'agent.local_runtime.frame_rejected', {
          ...ids,
          issues: parsed.error.issues.map((issue) => issue.path.join('.')).join(', '),
        })

        return
      }
      const frame = parsed.data

      switch (frame.t) {
        case 'metrics':
          metrics = frame.metrics
          metricsReceivedAt = Date.now()
          // This write is also the heartbeat, so a 5-second report adds none.
          presenceAt = metricsReceivedAt
          void refreshPresence()
          deps.recordMetrics?.(userId, deviceId, frame.metrics)
          break
        case 'status': {
          const reported = frame.status
          const atOnce = publishAtOnce(status, reported)

          status = reported
          // Publish a recovered catalog or an agent update before it is read back.
          const agents = reportedAgentsKey(reported)

          if (deps.recordAgents && agents !== recorded) {
            const record = deps.recordAgents

            recorded = agents
            // Present first, then noted as seen: a Box never reads offline before it joined. One at
            // a time, so an earlier report never overwrites a later one.
            recording = Promise.all([refreshPresence(), recording])
              .then(() => record(userId, deviceId, reported))
              .catch(() => {
                recorded = undefined
              })
          } else if (atOnce) void refreshPresence()
          break
        }
        case 'pong': // Answers the heartbeat; it counts as liveness like every other frame.
          break
        case 'dropped':
          // The old tunnel died on the computer's side; its close never reached us.
          logClosed(frame.code, frame.reason, { closed_by: 'desktop', silent_ms: frame.silentMs })
          break
        case 'opened':
          if (streams.has(frame.s)) void toStream(frame.s, { t: 'opened' })
          break
        case 'data':
          if (streams.has(frame.s)) void toStream(frame.s, { t: 'data', d: frame.d })
          break
        case 'close':
          if (streams.delete(frame.s))
            void toStream(frame.s, {
              t: 'close',
              ...(frame.code === undefined ? {} : { code: frame.code }),
              ...(frame.reason ? { reason: frame.reason } : {}),
            })
      }
      sawFrame()
    },
    closed(code, reason) {
      if (!ended) logClosed(code, reason || 'The connection closed', own())
      end()
    },
  }
}
