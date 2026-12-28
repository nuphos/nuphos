import { logRedactionFailure } from './redaction-failure'

import type { PreviewTextMetadata } from './preview-agent-update'
import type { EmitText } from './text-owners'

export type TextStream = {
  push: (text: string, metadata?: PreviewTextMetadata) => void
  /** Something else came between the text so far and what follows. */
  boundary: () => void
  /**
   * No more text belongs to what came so far. With `goesOn`, only what is held goes out, before
   * something that is shown as it came, and the turn goes on after it.
   */
  flush: (goesOn?: boolean) => void
}

/** Stands for text that could not be checked for keys. */
export const UNCHECKED = '[REDACTED:unchecked-text]'

/**
 * A stream that `create` makes, of which nothing is shown unchecked when a step of it throws. All
 * the text it held then goes away with it, and one mark is shown instead. Text that follows may be
 * the rest of a key that went away, so it is dropped too, up to the next flush.
 */
export function failClosed(create: (emit: EmitText) => TextStream, emit: EmitText): TextStream {
  let ready: Parameters<EmitText>[] = []
  const start = () =>
    create((text, metadata) => {
      ready.push([text, metadata])
    })
  // Made by the step that needs it, so one that cannot be made is a failed step like any other.
  let stream: TextStream | undefined
  let failed = false
  let last: PreviewTextMetadata | undefined

  // Text is sent only after the step that made it is over, so an `emit` that throws leaves nothing
  // half done. Its error goes to the caller.
  const step = (run: (current: TextStream) => void) => {
    let failure: { error: unknown } | undefined

    try {
      stream ??= start()
      run(stream)
    } catch (error) {
      failed = true
      stream = undefined
      failure = { error }
      ready.push([UNCHECKED, last])
    }
    const texts = ready

    ready = []
    for (const [text, metadata] of texts) emit(text, metadata)
    if (failure) logRedactionFailure(failure.error)
  }

  return {
    push(text, metadata) {
      if (failed) return
      last = metadata
      step((current) => {
        current.push(text, metadata)
      })
    },
    boundary() {
      if (failed) return
      step((current) => {
        current.boundary()
      })
    },
    flush(goesOn = false) {
      if (!failed)
        step((current) => {
          current.flush(goesOn)
        })
      // What follows may still be the rest of a key that went away.
      if (!goesOn) failed = false
    },
  }
}
