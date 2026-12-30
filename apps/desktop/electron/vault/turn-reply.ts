// A session's reply on its way to being sealed (turns.ts). Chunks of one frame are held for
// COALESCE_MS and sealed as one envelope. Keys are redacted first: once sealed, the backend can
// no longer find them. As the backend does in a plaintext reply, messages and thoughts are read
// apart, and what may be the start of a key waits for the rest of it until the turn ends.

import {
  autonomousResultOrigin,
  runtimeThreadStatus,
} from '../../../backend/src/lib/claude-code-preview/openab-update-meta.ts'
import { streamedKeyShapes } from '../../../backend/src/lib/claude-code-preview/streamed-keys.ts'

import { record } from './turn-seal.ts'

import type { Rpc } from './turn-frames.ts'
import type { Fields } from './turn-seal.ts'

const COALESCE_MS = 100
/** The runtime states and phases no more of a reply follows. */
const ENDED = new Set(['idle', 'interrupted'])
const ENDED_PHASES = new Set(['failed', 'resume_failed', 'interrupted'])

export function ended(state: unknown) {
  const { state: name, phase } = record(state) ?? {}

  return ENDED.has(String(name)) || ENDED_PHASES.has(String(phase))
}

/** Whether no more of the reply follows an update, read as the backend reads it. */
export function endsReply(update: Fields = {}) {
  switch (update.sessionUpdate) {
    case 'openab_session_interrupted':
      return true
    case 'usage_update':
      return autonomousResultOrigin(update) !== null
    case 'session_info_update':
      return (runtimeThreadStatus(update) ?? 'active') !== 'active'
    default:
      return ended(update.snapshot)
  }
}

/** The updates people see between two pieces of a reply; a state or a count is not one. */
const SHOWN = new Set(['tool_call', 'tool_call_update', 'steering_message'])

export const isShown = ({ method, params }: Rpc) =>
  method !== 'session/update' || SHOWN.has(String(params?.update?.sessionUpdate))

// Only the error's name: its message may quote the reply.
const reportUnchecked = (error: unknown) =>
  console.error('[vault] a reply could not be checked for keys', {
    error: error instanceof Error ? error.name : typeof error,
  })

/** One kind of chunk: the last one's frame, its text not read yet, and what holds back a key. */
type Stream = { frame: string; text: string; keys: ReturnType<typeof streamedKeyShapes> }

/** `send` gets each piece that can go, with the frame (a chunk without its text) it came in. */
export function heldReply(send: (frame: string, plain: string) => void) {
  const streams = new Map<string, Stream>()
  let last: Stream | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Sends what is held, but not what may be the start of a key. */
  const release = () => {
    clearTimeout(timer)
    timer = undefined
    if (!last) return
    const { text, frame, keys } = last

    last.text = ''
    keys.push(text, { messageId: frame })
  }
  const open = (kind: string, frame: string) => {
    const stream: Stream = {
      frame,
      text: '',
      // A key that began in one message and ended in another goes with the later one.
      keys: streamedKeyShapes(
        (plain, owner) => send(owner?.messageId ?? stream.frame, plain),
        reportUnchecked,
      ),
    }

    streams.set(kind, stream)

    return stream
  }
  const boundary = (except?: Stream) =>
    streams.forEach((stream) => stream !== except && stream.keys.boundary())

  return {
    release,
    add(kind: string, frame: string, text: string) {
      if (last?.frame !== frame) release()
      last = streams.get(kind) ?? open(kind, frame)
      last.frame = frame
      last.text += text
      boundary(last)
      timer ??= setTimeout(release, COALESCE_MS)
    },
    /**
     * Another frame goes by, after what can go: `whole` when no more of the reply follows,
     * `shown` when people see it between two pieces of the reply.
     */
    before(whole: boolean, shown = whole) {
      release()
      if (whole) streams.forEach((stream) => stream.keys.flush())
      if (whole || shown) boundary()
    },
  }
}
