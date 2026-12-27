// The agent's reply on its way to being sealed (turns.ts). Chunks of one shape are held for
// COALESCE_MS and sealed as one envelope. Keys are redacted first: once sealed, the backend can
// no longer find them. What may be the start of a key waits for the rest of it until the turn
// ends, as the backend holds it in a plaintext reply.

import { streamedKeyShapes } from '../../../backend/src/lib/claude-code-preview/streamed-key-shapes.ts'

const COALESCE_MS = 100

/** Reply text of one shape: what came since the last flush, and `keys`, which sends the rest. */
type Held = { text: string; shape: string; keys: ReturnType<typeof streamedKeyShapes> }

export function heldReply() {
  let held: Held | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Sends what is held; the start of a possible key only when `whole`. */
  const flush = (whole: boolean) => {
    clearTimeout(timer)
    timer = undefined
    if (!held) return
    held.keys.push(held.text)
    held.text = ''
    if (!whole) return
    held.keys.flush()
    held = undefined
  }

  return {
    flush,
    /** Holds a chunk; `send` gets each piece of its shape's text that can go. */
    add(shape: string, text: string, send: (plain: string) => void) {
      if (held && held.shape !== shape) flush(true)
      held ??= { text: '', shape, keys: streamedKeyShapes(send) }
      held.text += text
      timer ??= setTimeout(() => flush(false), COALESCE_MS)
    },
    /** Another frame goes by, after what can go; `ended` when no more of the reply follows. */
    before(ended: boolean) {
      flush(ended)
      held?.keys.boundary()
    },
  }
}
