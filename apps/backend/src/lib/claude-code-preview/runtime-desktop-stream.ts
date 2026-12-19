// The live stream of a conversation's or computer's desktop (runtime-desktop.ts finds
// it): the viewer's frames go to one `vnc` stream on the host's tunnel and back, and a
// teammate's or a `computer` card's access is rechecked while it is open.

import { recheckInvitation } from './desktop-invitation'
import { SERVER_HANDSHAKE, clientInputFilter } from './rfb-client-input'
import { runtimeDesktopTarget } from './runtime-desktop'
import { iceServers, isSignal, signalKind } from './webrtc-ice'

import type { Invited } from './desktop-invitation'
import type { RuntimeDesktopTarget } from './runtime-desktop'
import type { WebrtcConfig } from '@/config/webrtc'
import type { DeviceRuntimeSocketDeps } from '@/lib/agent/devices/local-runtime/socket'
import type { WSEvents } from 'hono/ws'

import { config } from '@/config'
import { markDesktopTakenOver } from '@/lib/agent/db/desktop-takeover'
import { tunnelBus } from '@/lib/agent/devices/local-runtime/bus'
import { runtimePresenceStore } from '@/lib/agent/devices/local-runtime/presence'
import { DeviceRuntimeSocket } from '@/lib/agent/devices/local-runtime/socket'
import { metricsRegistry } from '@/otel/metrics'

/** A client-to-server RFB message in base64 (a few bytes; a clipboard paste at most), or a control frame. */
const MAX_FRAME_CHARS = 64 * 1024
/** Base64 characters that hold the server's handshake, whole groups of four. */
const HANDSHAKE_CHARS = Math.ceil(SERVER_HANDSHAKE / 3) * 4

/** Relays the client's frames to one `vnc` stream on the Box's tunnel and back. */
export function runtimeDesktopEvents(
  target: RuntimeDesktopTarget,
  deps: DeviceRuntimeSocketDeps & {
    invitedNow?: () => Promise<Invited | undefined>
    recheckMs?: number
    webrtc?: WebrtcConfig
  } = {
    bus: tunnelBus(),
    presence: runtimePresenceStore(),
  },
): WSEvents {
  const { sessionId, display, viewer, tab, invited, ...device } = target
  // The card gone, a teammate only watches; no longer able to reply, their stream ends.
  const invitedNow =
    deps.invitedNow ??
    (async () =>
      (
        await runtimeDesktopTarget(
          device.teamId,
          viewer,
          sessionId,
          `${display}`,
          deps.presence,
          device.deviceId,
        )
      ).invited)
  let may = invited
  let stopRecheck = () => {}
  // The viewer is the actor: revoking them closes this stream and nobody else's.
  const stream = new DeviceRuntimeSocket(
    { ...device, actorId: viewer, purpose: tab ? 'browserView' : 'vnc' },
    deps,
  )
  // A viewer's hello can come before the computer's stream is open, and nothing can be sent until it is.
  const opened = new Promise<void>((resolve) => {
    stream.addEventListener('open', () => resolve())
  })
  const input = clientInputFilter()
  let holding = false
  // The viewer asked for WebRTC and this computer can serve it: only then do signals pass.
  let signaling = false
  let asked = false
  let toViewer = (_data: string) => {}
  /** Counted so a deployment sees how many streams set WebRTC up, and how many of those it served. */
  const counted = (kind: string, from: 'backend' | 'viewer' | 'computer') => {
    metricsRegistry().desktopWebrtcSignals.add(1, { kind, from })
  }
  const unsupported = () => {
    // A stream already counted as served stays served, even when telling the computer failed.
    if (!signaling) counted('unsupported', 'backend')
    toViewer('{"rtc":{"kind":"unsupported"}}')
  }
  /** Answers a viewer's `hello` with the ICE servers for its stream, or that WebSocket is all there is. */
  const hello = async () => {
    if (asked) return
    asked = true
    const servers = iceServers(viewer, deps.webrtc ?? config.webrtc)
    const status = (await deps.presence.get(device.userId, device.deviceId))?.status

    // An invitee too: the computer takes input over the peer connection only while it holds the
    // control this stream hands it, which a view-only invitee never gets and the card's end takes back.
    signaling = !tab && servers.length > 0 && status?.webrtc === true
    if (!signaling) {
      unsupported()

      return
    }
    counted('config', 'backend')
    toViewer(JSON.stringify({ rtc: { kind: 'config', iceServers: servers } }))
    await opened
    stream.send(JSON.stringify({ t: 'rtc', rtc: { kind: 'config', iceServers: servers } }))
  }
  const close = () => {
    stopRecheck()
    stream.close()
  }
  /** What goes on to the host: control frames as they are, RFB bytes minus input the viewer may not send yet. */
  const forward = (data: string): void => {
    if (data.startsWith('{')) {
      const frame = JSON.parse(data) as { owner?: string; rtc?: { kind?: string } }

      if (frame.rtc) {
        if (frame.rtc.kind === 'hello') void hello().catch(unsupported)
        else if (signaling && isSignal(frame.rtc.kind)) {
          counted(frame.rtc.kind!, 'viewer')
          stream.send(JSON.stringify({ t: 'rtc', rtc: frame.rtc }))
        }

        return
      }
      holding = frame.owner === 'human' && may !== 'view'
      stream.send(JSON.stringify({ t: 'control', owner: holding ? 'human' : 'agent' }))
      // A `computer` card for this display counts how long it was held.
      if (holding) void markDesktopTakenOver(sessionId, device.deviceId, display).catch(() => {})

      return
    }
    const bytes = input.push(Buffer.from(data, 'base64'), holding)

    if (!bytes) throw new Error('Invalid desktop frame')
    if (bytes.length) stream.send(bytes.toString('base64'))
  }

  return {
    onOpen(_event, ws) {
      // A viewer that asks gets the server's bytes as binary messages, a quarter fewer than base64.
      const binary = ws.url?.searchParams.get('binary') === '1'

      toViewer = (data) => {
        ws.send(data)
      }

      stream.addEventListener('open', () => {
        stream.send(
          JSON.stringify(
            tab
              ? { t: 'open', sessionId, tab: tab.id, width: tab.width, height: tab.height }
              : { t: 'open', sessionId, display, viewer },
          ),
        )
      })
      stream.addEventListener('message', ({ data }) => {
        // Bytes from a tunnel held on this replica; base64 from the bus or an older computer.
        if (Buffer.isBuffer(data)) {
          input.server(data)
          // The tunnel route reads each binary frame into a Buffer of its own ArrayBuffer.
          ws.send(binary ? (data as Buffer<ArrayBuffer>) : data.toString('base64'))
        } else if (typeof data === 'string' && data.startsWith('{')) {
          // Base64 never starts with a brace: a signal from the computer, passed on once asked for.
          const kind = signalKind(data)

          if (signaling && isSignal(kind) && data.length <= MAX_FRAME_CHARS) {
            counted(kind!, 'computer')
            ws.send(data)
          }
        } else if (typeof data === 'string') {
          // The filter keeps only the handshake, so a frame's start is all it needs decoded.
          input.server(Buffer.from(data.slice(0, HANDSHAKE_CHARS), 'base64'))
          ws.send(binary ? Buffer.from(data, 'base64') : data)
        }
      })
      stream.addEventListener('close', () => {
        ws.close(1011, 'The desktop is gone')
      })
      void stream.connect()
      if (invited)
        stopRecheck = recheckInvitation(invitedNow, deps.recheckMs, (now) => {
          may = now
          try {
            // The card answered or withdrawn: the Box goes back to the agent; they keep watching.
            if (may === 'view' && holding) forward('{"owner":"agent"}')
          } catch {
            may = undefined
          }
          if (may) return
          ws.close(1008, 'The invitation ended')
          close()
        })
    },
    onMessage(event, ws) {
      try {
        if (typeof event.data !== 'string' || event.data.length > MAX_FRAME_CHARS)
          throw new Error('Invalid desktop frame')
        forward(event.data)
      } catch {
        close()
        ws.close(1008, 'Invalid desktop frame')
      }
    },
    onClose: close,
    onError: close,
  }
}
