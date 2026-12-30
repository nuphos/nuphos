// Reply chunks on their way to being sealed (turns.ts). Chunks of one shape are held for
// COALESCE_MS and go as one text, with any Nuphos token taken out. What may be the start of a
// token waits for the rest of it, also past other frames, until the reply ends. Its first few
// characters read as part of a word, so they go; they are read again with what follows.

import {
  cutToken,
  openBeginning,
  redactCutShort,
  redactTokens,
  unfinishedToken,
} from './turn-redact.ts'

const COALESCE_MS = 100

type Chunk<T> = { session: string; kind: string; shape: string; of: T; text: string }
/** `sent` counts the characters of `text` that have gone already. */
type Held<T> = Omit<Chunk<T>, 'kind'> & { sent: number }

/** What of `redacted` follows what has gone; all of it when a token reaches back into that. */
function unsent(redacted: string, { text, sent }: { text: string; sent: number }) {
  return redacted.startsWith(text.slice(0, sent)) ? redacted.slice(sent) : redacted
}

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

    if (cut <= last.sent) return
    const text = last.text.slice(0, cut)
    const open = cut === last.text.length ? openBeginning(text) : ''
    const out = unsent(redactTokens(text), { text, sent: last.sent })

    last.text = open + last.text.slice(cut)
    last.sent = open.length
    send(last.of, out)
  }

  return {
    add({ session, kind, shape, of, text }: Chunk<T>) {
      if (last && last.shape !== shape) release(cutToken)
      const stream = `${session} ${kind}`

      const held = streams.get(stream)

      // What waited goes with this chunk's frame.
      last = { session, shape, of, text: (held?.text ?? '') + text, sent: held?.sent ?? 0 }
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
        if (one.text.length > one.sent) send(one.of, unsent(redactCutShort(one.text), one))
      }
    },
  }
}
