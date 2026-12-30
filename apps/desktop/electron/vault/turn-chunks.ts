// Reply chunks on their way to being sealed (turns.ts). Chunks of one shape are held for
// COALESCE_MS and go as one text, with any Nuphos token taken out. What may be the start of a
// token waits for the rest of it, also past other frames, until the reply ends.

import { cutToken, redactCutShort, redactTokens, unfinishedToken } from './turn-redact.ts'

const COALESCE_MS = 100

type Chunk<T> = { session: string; kind: string; shape: string; of: T; text: string }
type Held<T> = Omit<Chunk<T>, 'kind'>

export function heldChunks<T>(send: (of: T, text: string) => void) {
  // One per session and kind, so a thought does not end a message.
  const streams = new Map<string, Held<T>>()
  let last: Held<T> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  /** Sends what is held of the last chunk's stream, up to where `upTo` says a token may begin. */
  const release = (upTo: (text: string) => number) => {
    stop()
    if (!last) return
    const cut = upTo(last.text)

    if (cut === 0) return
    const text = last.text.slice(0, cut)

    last.text = last.text.slice(cut)
    send(last.of, redactTokens(text))
  }

  return {
    add({ session, kind, shape, of, text }: Chunk<T>) {
      if (last && last.shape !== shape) release(cutToken)
      const stream = `${session} ${kind}`

      // What waited goes with this chunk's frame.
      last = { session, shape, of, text: (streams.get(stream)?.text ?? '') + text }
      streams.set(stream, last)
      timer ??= setTimeout(() => release(unfinishedToken), COALESCE_MS)
    },
    /** Another frame goes by, after what can go. */
    interrupt: () => release(cutToken),
    /** No more of the reply follows: that of `session`, or every one. */
    end(session?: string) {
      for (const [stream, one] of streams) {
        if (session !== undefined && one.session !== session) continue
        if (one === last) {
          stop()
          last = undefined
        }
        streams.delete(stream)
        if (one.text) send(one.of, redactCutShort(one.text))
      }
    },
  }
}
