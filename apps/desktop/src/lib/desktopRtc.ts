import {
  formatDesktopRtcIcePath,
  sameDesktopRtcIcePath,
  selectedIcePathFromStats,
} from './desktopRtcIcePath.ts'
import { keysym, remotePoint, rfbButtons } from './desktopRtcInput.ts'

import type { DesktopRtcIcePath } from './desktopRtcIcePath.ts'
import type { IpcVncChannel } from './ipcVncChannel'

export type DesktopRtcOptions = {
  streamId?: string
}

type Signal = {
  kind?: string
  iceServers?: RTCIceServer[]
  sdp?: string
  candidate?: RTCIceCandidateInit
}

/**
 * The viewer's half of a desktop over WebRTC. It asks with `hello`, answers the computer's
 * offer, and shows its H.264 track in `video`. `live` is called once the picture plays and the
 * input channel is open; `lost` if the connection then fails. Where the backend or the computer
 * has no WebRTC it never gets a config and nothing else changes: noVNC keeps the desktop.
 */
export class DesktopRtc {
  private pc: RTCPeerConnection | undefined
  private input: RTCDataChannel | undefined
  /** Where the computer offers it, moves with no button down go here: never sent again, nor waited for. */
  private hover: RTCDataChannel | undefined
  private playing = false
  private done = false
  /** Signals are applied in the order they came. */
  private queue: Promise<void> = Promise.resolve()
  private readonly channel: IpcVncChannel
  private readonly video: HTMLVideoElement
  private readonly live: () => void
  private readonly lost: () => void
  private readonly streamId: string | undefined
  private sentInput = false
  private icePath: DesktopRtcIcePath | undefined

  constructor(
    channel: IpcVncChannel,
    video: HTMLVideoElement,
    live: () => void,
    lost: () => void,
    options?: DesktopRtcOptions,
  ) {
    this.channel = channel
    this.video = video
    this.live = live
    this.lost = lost
    this.streamId = options?.streamId
    channel.onsignal = (rtc) => {
      this.queue = this.queue
        .then(() => this.handle((rtc ?? {}) as Signal))
        .catch(() => this.fail())
    }
    video.addEventListener('playing', () => {
      this.playing = true
      this.check()
    })
  }

  /** Asks the backend for ICE servers; the computer's offer follows. */
  hello(): void {
    this.channel.signal({ kind: 'hello' })
  }

  /** Sends an input event as text, a `hover` one where it may be lost; false while the channel is not open. */
  send(event: object, hover = false): boolean {
    const channel = hover && this.hover?.readyState === 'open' ? this.hover : this.input

    if (channel?.readyState !== 'open') return false
    channel.send(JSON.stringify(event))
    // RTT can still be missing at first playback. Sample once more on the first input.
    if (!this.sentInput) {
      this.sentInput = true
      void this.readIcePath()
    }

    return true
  }

  /** Reads the selected ICE candidate pair and RTT from the active peer connection. */
  async readIcePath(): Promise<DesktopRtcIcePath | null> {
    const pc = this.pc

    if (!pc || typeof pc.getStats !== 'function') return null

    let report: RTCStatsReport

    try {
      report = await pc.getStats()
    } catch {
      return null
    }

    if (this.done || this.pc !== pc) return null
    const info = selectedIcePathFromStats(report)

    if (!info) return null
    this.writeIcePathDiagnostics(info)

    return info
  }

  stop(): void {
    if (this.done) return
    this.done = true
    this.icePath = undefined
    this.clearIcePathDataset()
    this.channel.onsignal = null
    if (this.pc) this.channel.signal({ kind: 'bye' })
    this.pc?.close()
    this.pc = undefined
    this.video.srcObject = null
  }

  private async handle(rtc: Signal): Promise<void> {
    if (this.done) return
    // The computer's peer ended, perhaps killed: no need to wait for ICE to notice.
    if (rtc.kind === 'bye') return this.fail()
    if (rtc.kind === 'config') {
      const pc = new RTCPeerConnection({ iceServers: rtc.iceServers })

      this.pc = pc
      pc.onicecandidate = (event) => {
        if (event.candidate)
          this.channel.signal({ kind: 'candidate', candidate: event.candidate.toJSON() })
      }
      pc.ontrack = (event) => {
        this.video.srcObject = event.streams[0] ?? new MediaStream([event.track])
        void this.video.play().catch(() => null)
      }
      pc.ondatachannel = (event) => {
        if (event.channel.label === 'hover') {
          this.hover = event.channel

          return
        }
        event.channel.onopen = () => this.check()
        this.input = event.channel
      }
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          void this.readIcePath()
        }
      }
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') void this.readIcePath()
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') this.fail()
      }
    } else if (rtc.kind === 'offer' && this.pc) {
      await this.pc.setRemoteDescription({ type: 'offer', sdp: rtc.sdp })
      await this.pc.setLocalDescription(await this.pc.createAnswer())
      this.channel.signal({ kind: 'answer', sdp: this.pc.localDescription?.sdp })
    } else if (rtc.kind === 'candidate' && this.pc && rtc.candidate) {
      await this.pc.addIceCandidate(rtc.candidate)
    }
  }

  private liveSent = false

  private check(): void {
    if (this.done || this.liveSent || !this.playing || this.input?.readyState !== 'open') return
    this.liveSent = true
    void this.readIcePath()
    this.live()
  }

  private writeIcePathDiagnostics(info: DesktopRtcIcePath): void {
    const dataset = (this.video as Partial<Pick<HTMLVideoElement, 'dataset'>>).dataset

    if (dataset) {
      dataset.rtcIcePath = info.path
      dataset.rtcLocalCandidateType = info.localType
      dataset.rtcRemoteCandidateType = info.remoteType
      if (info.relayProtocol) dataset.rtcRelayProtocol = info.relayProtocol
      else delete dataset.rtcRelayProtocol
      if (info.rttMs === null) delete dataset.rtcRttMs
      else dataset.rtcRttMs = String(info.rttMs)
    }

    if (sameDesktopRtcIcePath(this.icePath, info)) return
    this.icePath = info
    const prefix = this.streamId ? `[desktop-rtc] stream=${this.streamId}` : '[desktop-rtc]'

    console.info(`${prefix} ice=${formatDesktopRtcIcePath(info)}`)
  }

  private clearIcePathDataset(): void {
    const dataset = (this.video as Partial<Pick<HTMLVideoElement, 'dataset'>>).dataset

    if (!dataset) return
    delete dataset.rtcIcePath
    delete dataset.rtcLocalCandidateType
    delete dataset.rtcRemoteCandidateType
    delete dataset.rtcRelayProtocol
    delete dataset.rtcRttMs
  }

  private fail(): void {
    if (this.done) return
    const was = this.liveSent

    this.stop()
    // Before the picture came, noVNC has the desktop all along; after, it was told to stop asking.
    if (was) this.lost()
  }
}

/**
 * Sends what a person does over `video` as input events while `held()`: the pointer in
 * the picture's own coordinates, the wheel as RFB buttons 4 and 5, keys as X keysyms.
 */
export function listenInput(
  video: HTMLVideoElement,
  rtc: DesktopRtc,
  held: () => boolean,
): () => void {
  const keys = new Set<number>()
  let last: { x: number; y: number } | undefined
  const pointer = (event: MouseEvent, extra = 0, hover = false) => {
    const box = video.getBoundingClientRect()
    const at = remotePoint({ x: event.clientX - box.left, y: event.clientY - box.top }, box, {
      width: video.videoWidth,
      height: video.videoHeight,
    })

    if (!at) return
    last = at
    const b = rfbButtons(event.buttons) | extra

    rtc.send({ k: 'p', ...at, b }, hover && b === 0)
  }
  const key = (event: KeyboardEvent, d: boolean) => {
    const s = keysym(event.key)

    if (!held() || s === undefined) return
    event.preventDefault()
    if (d) keys.add(s)
    else keys.delete(s)
    rtc.send({ k: 'k', d, s })
  }

  for (const type of ['pointermove', 'pointerdown', 'pointerup'] as const)
    video.addEventListener(type, (event) => {
      if (!held()) return
      if (type === 'pointerdown') video.focus()
      pointer(event, 0, type === 'pointermove')
    })
  video.addEventListener('wheel', (event) => {
    if (!held()) return
    event.preventDefault()
    pointer(event, event.deltaY < 0 ? 8 : 16)
    pointer(event)
  })
  video.addEventListener('contextmenu', (event) => {
    if (held()) event.preventDefault()
  })
  video.addEventListener('keydown', (event) => key(event, true))
  video.addEventListener('keyup', (event) => key(event, false))

  // Handing control back lets go of what is down: the computer drops input once it is not held.
  return () => {
    for (const s of keys) rtc.send({ k: 'k', d: false, s })
    keys.clear()
    if (last) rtc.send({ k: 'p', ...last, b: 0 })
  }
}
