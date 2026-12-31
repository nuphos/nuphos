import { useEffect, useRef, useState } from 'react'

import { keepDesktopConnected } from '../lib/desktopConnection'
import { DesktopRtc, listenInput } from '../lib/desktopRtc'
import { IpcVncChannel } from '../lib/ipcVncChannel'

import type { DesktopAttach, DesktopPhase } from '../lib/desktopConnection'
import type RFB from '@novnc/novnc'

/** How long an attempt has to show its first picture, the handshake included. */
const FIRST_PICTURE_MS = 8_000

/**
 * Calls `shown` once noVNC's canvas, transparent until a frame lands on it, has a
 * picture, or `failed` if none comes in time; returns how to stop waiting.
 */
function awaitPicture(host: HTMLElement, shown: () => void, failed: () => void): () => void {
  const since = Date.now()
  const timer = setInterval(() => {
    const canvas = host.querySelector('canvas')
    const drawn = canvas?.width
      ? canvas.getContext('2d')?.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3]
      : 0

    if (drawn) shown()
    else if (Date.now() - since < FIRST_PICTURE_MS) return
    else failed()
    clearInterval(timer)
  }, 250)

  return () => {
    clearInterval(timer)
  }
}

/**
 * A conversation's desktop, live: noVNC over the main process's stream `id`,
 * view-only until `hold(true)` takes it over. Nothing is kept of what it shows.
 * A dropped stream reconnects as a viewer again: the host hands the desktop back
 * when a stream closes.
 */
export function useLiveDesktop(
  id: string | undefined,
  target: { teamId: string; sessionId: string | undefined; display: number; deviceId?: string },
) {
  const { teamId, sessionId, display, deviceId } = target
  const host = useRef<HTMLDivElement>(null)
  const rfbRef = useRef<RFB | null>(null)
  const channelRef = useRef<IpcVncChannel | null>(null)
  const retryRef = useRef<() => void>(() => {})
  /** Set once the picture came over WebRTC, which input then goes back on instead of noVNC. */
  const liveRef = useRef(false)
  const holdingRef = useRef(false)
  const releaseRef = useRef<() => void>(() => {})
  /** Set when a WebRTC picture failed: the reconnect keeps to noVNC. */
  const noRtcRef = useRef(false)
  const [phase, setPhase] = useState<DesktopPhase>({ kind: 'connecting' })
  const [holding, setHolding] = useState(false)

  useEffect(() => {
    const element = host.current

    if (!element || !sessionId || !id) return
    // The main process signs each stream with the current token; nothing is held here.
    const attach =
      (Rfb: typeof RFB): DesktopAttach =>
      ({ opened, closed }) => {
        const channel = new IpcVncChannel(id).open({ teamId, sessionId, display, deviceId })
        const rfb = new Rfb(element, channel as unknown as WebSocket, { shared: true })

        rfb.viewOnly = true
        rfb.scaleViewport = true
        rfb.background = 'transparent'
        // Connected once the desktop shows: a stream that never draws counts as a failed
        // attempt, so it says so instead of staying blank. The clock starts with the
        // attempt, not the handshake: a stream that opens and then never answers would
        // otherwise leave it waiting forever.
        const stopWaiting = awaitPicture(element, opened, closed)
        // A refusal carries the backend's status, which decides whether retrying can help.
        const disconnected = () => {
          closed(channel.refused, channel.reason)
        }

        rfb.addEventListener('disconnect', disconnected)
        // Asked for once the stream is open; noVNC shows the desktop until the picture arrives.
        let rtc: DesktopRtc | undefined
        let video: HTMLVideoElement | undefined

        if (!noRtcRef.current && typeof RTCPeerConnection === 'function') {
          const picture = document.createElement('video')

          picture.muted = true
          picture.tabIndex = 0
          picture.style.cssText =
            'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;outline:none;visibility:hidden'
          if (getComputedStyle(element).position === 'static') element.style.position = 'relative'
          element.append(picture)
          video = picture
          rtc = new DesktopRtc(
            channel,
            picture,
            () => {
              // Paused, noVNC may never draw, and waiting for it would drop this connection.
              stopWaiting()
              opened()
              channel.paused = true
              liveRef.current = true
              rfb.viewOnly = true
              picture.style.visibility = 'visible'
            },
            () => {
              noRtcRef.current = true
              closed()
            },
            { streamId: id },
          )
          releaseRef.current = listenInput(picture, rtc, () => holdingRef.current)
          channel.opened = () => rtc?.hello()
        }
        rfbRef.current = rfb
        channelRef.current = channel
        setHolding(false)
        holdingRef.current = false
        liveRef.current = false

        return () => {
          rtc?.stop()
          video?.remove()
          liveRef.current = false
          stopWaiting()
          rfb.removeEventListener('disconnect', disconnected)
          rfb.disconnect()
          if (rfbRef.current === rfb) rfbRef.current = null
          if (channelRef.current === channel) channelRef.current = null
        }
      }
    let connection: { stop: () => void } | undefined
    let stopped = false

    // noVNC only where a desktop is shown: it is loaded with the first one.
    void import('@novnc/novnc').then(({ default: Rfb }) => {
      if (stopped) return
      const started = keepDesktopConnected({
        attach: attach(Rfb),
        onPhase: setPhase,
      })

      connection = started
      retryRef.current = started.restart
    })

    return () => {
      stopped = true
      connection?.stop()
    }
  }, [id, sessionId, teamId, display, deviceId])

  /** Takes the desktop over, or hands it back to the agent. */
  const hold = (next: boolean) => {
    if (!next) releaseRef.current()
    channelRef.current?.control(next ? 'human' : 'agent')
    if (rfbRef.current) rfbRef.current.viewOnly = !next || liveRef.current
    holdingRef.current = next
    setHolding(next)
  }

  return { host, phase, holding, hold, retry: () => retryRef.current() }
}
