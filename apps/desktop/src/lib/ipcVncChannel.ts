import { api } from '../api'

import type { DesktopTarget } from '../api/local-terminal-types'

type Handler<E> = ((event: E) => void) | null

/** An older backend still sends base64 text. */
function toBytes(data: string | ArrayBuffer): ArrayBuffer {
  if (typeof data !== 'string') return data
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)

  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)

  return bytes.buffer
}

function toBase64(data: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  let binary = ''

  for (const byte of bytes) binary += String.fromCharCode(byte)

  return btoa(binary)
}

/**
 * The WebSocket surface noVNC attaches to, over the main process's socket to a
 * conversation's desktop: the desktop's bytes cross IPC as they are (base64 from an
 * older backend), and input goes back as base64. Taking the desktop over is a control frame on the same stream.
 */
export class IpcVncChannel {
  readyState: number = WebSocket.CONNECTING
  binaryType = 'arraybuffer'
  protocol = ''
  onopen: Handler<Event> = null
  onmessage: Handler<{ data: ArrayBuffer }> = null
  onclose: Handler<CloseEvent> = null
  onerror: Handler<Event> = null
  /** Called as the stream opens, besides `onopen`, which noVNC takes for itself. */
  opened: (() => void) | null = null
  /** A WebRTC signal from the computer, as the backend passes it on. */
  onsignal: ((rtc: unknown) => void) | null = null
  /** Once true the picture comes over WebRTC: the desktop's bytes are dropped, so noVNC stops asking for more. */
  paused = false
  /** The status the backend answered with instead of the desktop, once closed. */
  refused: number | undefined
  /** Why, in the computer's words. */
  reason: string | undefined
  private readonly id: string
  private readonly stop: () => void

  constructor(id: string) {
    this.id = id
    this.stop = api.onRuntimeDesktopEvent((event) => {
      if (event.id !== id) return
      if (event.type === 'open') {
        this.readyState = WebSocket.OPEN
        this.onopen?.(new Event('open'))
        this.opened?.()
      } else if (event.type === 'data') {
        // Base64 never starts with a brace, and neither does an RFB message sent as bytes.
        if (typeof event.data === 'string' && event.data.startsWith('{'))
          this.onsignal?.((JSON.parse(event.data) as { rtc?: unknown }).rtc)
        else if (!this.paused) this.onmessage?.({ data: toBytes(event.data) })
      } else {
        this.refused = event.refused
        this.reason = event.reason
        this.finish()
      }
    })
  }

  /** Asks the main process for the socket; the stream's `open` arrives as an event. */
  open(target: DesktopTarget): this {
    api.runtimeDesktopStart(this.id, target).catch(() => {
      this.finish()
    })

    return this
  }

  send(data: ArrayBuffer | ArrayBufferView): void {
    if (this.readyState === WebSocket.OPEN) void api.runtimeDesktopInput(this.id, toBase64(data))
  }

  /** Who holds the desktop: a human viewer pauses the agent's input tools on it. */
  control(owner: 'human' | 'agent'): void {
    if (this.readyState === WebSocket.OPEN)
      void api.runtimeDesktopInput(this.id, JSON.stringify({ t: 'control', owner }))
  }

  /** Text to the backend for the WebRTC handshake: `hello` first, then answer and candidates. */
  signal(rtc: object): void {
    if (this.readyState === WebSocket.OPEN)
      void api.runtimeDesktopInput(this.id, JSON.stringify({ rtc }))
  }

  close(): void {
    void api.runtimeDesktopClose(this.id)
    this.finish()
  }

  private finish(): void {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    this.stop()
    this.onclose?.(new CloseEvent('close'))
  }
}
