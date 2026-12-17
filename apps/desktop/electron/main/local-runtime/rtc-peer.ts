import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

import { launchChromium, Cdp, helperPage } from './cli-chromium.ts'

import type { Helper, OpenHelper } from './browser-video.ts'
import type { RfbScreen } from './rfb-client.ts'

/** The page offers its host addresses as they are: a name only multicast resolves cannot cross many networks. */
const HOST_ADDRESSES = '--disable-features=WebRtcHideLocalIpsWithMdns'

/** Where in the helper page a computer's screen is drawn, offered as one H.264 video track. */
const PAGE = `(() => {
  const MAX_INPUT = 128
  const canvas = document.createElement('canvas')
  // Only a canvas in the page is sampled for the track.
  document.body.append(canvas)
  const ctx = canvas.getContext('2d')
  // A canvas yields a frame only when drawn on; drawing a pixel back keeps a still screen's picture coming.
  setInterval(() => ctx.putImageData(ctx.getImageData(0, 0, 1, 1), 0, 0), 1000)
  const out = []
  let decoder, shown
  let pc
  const send = (rtc) => out.push(JSON.stringify({ rtc }))
  window.rtc = {
    size(w, h) { canvas.width = w; canvas.height = h },
    rect(x, y, w, h, b64) {
      const bin = atob(b64)
      const px = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < px.length; i++) px[i] = bin.charCodeAt(i)
      ctx.putImageData(new ImageData(px, w, h), x, y)
    },
    // A Mac's screen arrives as H.264 frames: they are decoded onto the canvas, which is then sent as the track.
    async h264(flags, b64) {
      const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      // A keyframe holds an IDR slice (NAL type 5), after a start code of three or four bytes.
      const key = data.some((byte, i) => i > 2 && byte === 1 && data[i - 1] === 0 && data[i - 2] === 0 && (data[i + 1] & 31) === 5)
      if ((flags & 1) || !decoder || decoder.state === 'closed') {
        decoder?.close()
        decoder = new VideoDecoder({
          output: (frame) => {
            ctx.drawImage(frame, 0, 0)
            frame.close()
            shown?.resolve()
          },
          error: (e) => shown?.reject(e),
        })
        decoder.configure({ codec: 'avc1.640033', avc: { format: 'annexb' }, optimizeForLatency: true })
      }
      let timer
      const drawn = new Promise((resolve, reject) => {
        shown = { resolve, reject }
        timer = setTimeout(() => reject(new Error('The picture did not decode.')), 3000)
      })
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: performance.now() * 1000, data }))
      await drawn.finally(() => clearTimeout(timer))
    },
    async start(iceServers) {
      pc = new RTCPeerConnection({ iceServers })
      // The viewer's input comes through the page as text, queued with the signals.
      pc.createDataChannel('input').onmessage = (m) => {
        // An input event is a few dozen bytes.
        if (typeof m.data === 'string' && m.data.length <= MAX_INPUT) out.push(JSON.stringify({ input: m.data }))
      }
      pc.onicecandidate = (e) => e.candidate && send({ kind: 'candidate', candidate: e.candidate.toJSON() })
      const [track] = canvas.captureStream(30).getVideoTracks()
      // The viewer maps clicks into the picture's own size, so it must stay the screen's size.
      track.contentHint = 'detail'
      const video = pc.addTransceiver(track, { direction: 'sendonly' })
      const codecs = RTCRtpSender.getCapabilities('video').codecs
      video.setCodecPreferences(codecs.filter((c) => c.mimeType === 'video/H264'))
      await pc.setLocalDescription(await pc.createOffer())
      send({ kind: 'offer', sdp: pc.localDescription.sdp })
    },
    async signal(rtc) {
      if (!pc) return
      if (rtc.kind === 'answer') await pc.setRemoteDescription({ type: 'answer', sdp: rtc.sdp })
      else if (rtc.kind === 'candidate') await pc.addIceCandidate(rtc.candidate)
    },
    take() { return out.splice(0) },
  }
})()`

/**
 * Makes a peer per viewer, each in a headless Chromium of its own, or nothing where this
 * computer has no Chromium: then it does not claim WebRTC, and viewers keep the RFB bytes.
 */
export function rtcPeers(dataDir: string, executable?: string): (() => RtcPeer) | undefined {
  return executable
    ? () => new RtcPeer(openRtcHelper(executable, join(dataDir, 'rtc', randomUUID())))
    : undefined
}

/** A Chromium that has not shown its page by now is not going to. */
const OPEN_MS = 15_000

export function openRtcHelper(executable: string, profile: string, openMs = OPEN_MS): OpenHelper {
  return async () => {
    const browser = launchChromium(executable, profile, [HOST_ADDRESSES])
    const cdp = new Cdp(browser)
    // Closing the pipe ends the browser; its profile goes with it.
    const quit = () => {
      browser.write.end()
      void browser.exited.then(() => rmSync(profile, { recursive: true, force: true }))
    }
    let timer: ReturnType<typeof setTimeout> | undefined

    void browser.exited.then(() => cdp.end())
    try {
      const page = await Promise.race([
        helperPage(cdp),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('The helper page did not open.')), openMs)
        }),
      ])

      return {
        evaluate: (script) => page.evaluate(script),
        close: () => {
          page.close()
          quit()
        },
      }
    } catch (error) {
      quit()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * One computer's screen offered to one viewer as H.264 over WebRTC. The page draws what the
 * screen sends and encodes it as a track; the signals it makes come out of `drain`.
 */
export class RtcPeer implements RfbScreen {
  private helper: Helper | undefined
  private ended = false
  private ready: Promise<void> = Promise.resolve()
  /** Paints in the order the screen sent them. */
  private queue: Promise<void> = Promise.resolve()

  private readonly open: OpenHelper

  constructor(open: OpenHelper) {
    this.open = open
  }

  /** Opens the page and offers the screen to a viewer who got `iceServers`. */
  start(iceServers: unknown): void {
    this.ready = this.open().then(async (helper) => {
      if (this.ended) return helper.close()
      this.helper = helper
      await helper.evaluate(PAGE)
      await helper.evaluate(`rtc.start(${JSON.stringify(iceServers)})`)
    })
    // A page that never opened, or broke, ends the peer; the viewer stays on the RFB bytes.
    this.ready.catch(() => this.end())
  }

  resize(width: number, height: number): Promise<void> {
    return this.run(`rtc.size(${String(width)},${String(height)})`)
  }

  rect(x: number, y: number, width: number, height: number, rgba: Buffer): Promise<void> {
    return this.run(`rtc.rect(${[x, y, width, height].join(',')},'${rgba.toString('base64')}')`)
  }

  h264(flags: number, data: Buffer): Promise<void> {
    return this.run(`rtc.h264(${String(flags)},'${data.toString('base64')}')`)
  }

  /** A signal from the viewer for the peer connection. */
  signal(rtc: unknown): void {
    void this.run(`rtc.signal(${JSON.stringify(rtc)})`)
  }

  /** The signals the peer has made since the last call, each a JSON text. */
  async drain(): Promise<string[]> {
    await this.ready.catch(() => {})
    if (!this.helper || this.ended) return []

    try {
      return (await this.helper.evaluate('rtc.take()')) as string[]
    } catch {
      // The browser went away: this peer is over, and its viewer falls back to the RFB bytes.
      this.end()

      return []
    }
  }

  end(): void {
    this.ended = true
    this.helper?.close()
    this.helper = undefined
  }

  /** Settles once the page has run `script`, in order after the ones before it. */
  private run(script: string): Promise<void> {
    this.queue = this.queue
      .then(() => this.ready)
      .then(() => (this.ended ? undefined : this.helper?.evaluate(script)))
      .then(() => {})
      .catch(() => this.end())

    return this.queue
  }
}
