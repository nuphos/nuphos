// Reply chunks on their way to being sealed (turns.ts). Chunks of one shape are held for
// COALESCE_MS and go as one text, with any Nuphos token taken out. What may be the start of a
// token waits for the rest of it, also past other frames, until the reply ends.

import { redactCutShort, redactTokens, unfinishedToken } from './turn-redact.ts'

const COALESCE_MS = 100

/** `before` is the last character of the stream that was sent. */
type Held<T> = { of: T; shape: string; text: string; before: string }

export function heldChunks<T>(send: (of: T, text: string) => void) {
  // One per session and kind, so a thought does not end a message.
  const streams = new Map<string, Held<T>>()
  let last: Held<T> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  /** Sends what is held, but not what may be the start of a token. */
  const release = (interrupted: boolean) => {
    stop()
    if (!last) return
    const { text, before } = last
    let cut = unfinishedToken(text)

    // One or two letters that end a word are the word's: they do not wait behind another frame.
    if (interrupted && text.length - cut < 3 && /\w/.test(text[cut - 1] ?? before))
      cut = text.length
    if (cut === 0) return
    last.text = text.slice(cut)
    last.before = text[cut - 1] ?? before
    send(last.of, redactTokens(text.slice(0, cut)))
  }

  return {
    add(stream: string, shape: string, of: T, text: string) {
      if (last && last.shape !== shape) release(true)
      const held = streams.get(stream)

      // What waited goes with this chunk's frame.
      last = { of, shape, text: (held?.text ?? '') + text, before: held?.before ?? '' }
      streams.set(stream, last)
      timer ??= setTimeout(() => release(false), COALESCE_MS)
    },
    /** Another frame goes by, after what can go. */
    interrupt: () => release(true),
    /** No more of the reply follows. */
    end() {
      stop()
      for (const { of, text } of streams.values()) if (text) send(of, redactCutShort(text))
      streams.clear()
      last = undefined
    },
  }
}
