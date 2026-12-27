// An answer to a host tool's card moves the turn to the stream the answer opened. The pause
// watcher does that on its next tick, so the card holds the call until then: the frames of the
// agent's next call, such as its next card, then reach the client that answered.
import { previewRunStreamId } from '../run-frame-bridge'

import type { PreviewToolContext } from '../preview-tool-context'

const HAND_OFF_WAIT_MS = 3_000
const HAND_OFF_POLL_MS = 50

export type AnsweringStreamOptions = {
  current?: (ctx: PreviewToolContext) => Promise<string | undefined>
  waitMs?: number
  pollMs?: number
}

/** Resolves once the turn runs on `streamId`, or after a short bound if it never does. */
export async function onAnsweringStream(
  ctx: PreviewToolContext,
  streamId: string | undefined,
  options: AnsweringStreamOptions = {},
): Promise<void> {
  // A Bot chat, Slack or Discord answer opens no stream: the turn stays where it is.
  if (!streamId) return
  const current = options.current ?? previewRunStreamId
  const deadline = Date.now() + (options.waitMs ?? HAND_OFF_WAIT_MS)

  while ((await current(ctx).catch(() => undefined)) !== streamId) {
    if (Date.now() >= deadline) return
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? HAND_OFF_POLL_MS))
  }
}
