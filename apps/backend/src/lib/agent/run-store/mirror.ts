import { redisEnabled, withRedis } from '@/lib/redis'

import {
  FINISHED_RUN_KEY_TTL_SEC,
  frameType,
  REPLAY_FIELD_MAX_BYTES,
  RUN_KEY_TTL_SEC,
  RUN_STREAM_FRAME_MAX_BYTES,
  RUN_STREAM_MAXLEN,
  streamKey,
} from './shared'

// Frames not sent yet and their conversations, by stream key.
const unsent = new Map<string, [sessionId: string, frame: string][]>()

/** Fire-and-forget append a frame to the Redis Stream. Order is preserved on a
 *  single ioredis client (pipelined FIFO). The frames of one event-loop turn are
 *  sent together, so a burst costs one EXPIRE and one op timer. Failures are
 *  logged inside withRedis and don't surface to callers. */
export function mirrorAgentRunFrame(
  userId: string,
  sessionId: string,
  streamId: string,
  frame: string,
): void {
  if (!redisEnabled()) return
  const key = streamKey(userId, streamId)
  const frames = unsent.get(key)

  if (frames) {
    frames.push([sessionId, frame])

    return
  }
  unsent.set(key, [[sessionId, frame]])
  setImmediate(sendUnsentFrames, key)
}

function sendUnsentFrames(key: string): void {
  const frames = unsent.get(key)

  if (!frames) return
  unsent.delete(key)

  // Not a pipeline: when the connection closes, ioredis resends unanswered
  // commands but drops the unanswered rest of a pipeline.
  void withRedis((c) =>
    Promise.all([
      ...frames.map(([sessionId, frame]) =>
        c.xadd(
          key,
          'MAXLEN',
          '~',
          String(RUN_STREAM_MAXLEN),
          '*',
          'f',
          replayFrame(frame),
          's',
          sessionId,
        ),
      ),
      c.expire(key, RUN_KEY_TTL_SEC),
    ]),
  )
}

/** Frame-count placeholder for live `tool-output-delta` so Redis never holds terminal output while client `resumeFrom` indices stay aligned. */
export const OMITTED_TOOL_OUTPUT_DELTA_FRAME =
  'data: {"type":"tool-output-delta","omitted":true}\n\n'

/**
 * The frame as a reconnecting client replays it. `tool-output-delta` never keeps
 * its output in Redis. Any other oversized frame keeps its place (clients resume
 * by frame count) and its small fields (type, ids, names), while each large field
 * becomes `{ omitted, bytes }`; the live stream still carried the full frame.
 */
export function replayFrame(frame: string): string {
  if (frameType(frame) === 'tool-output-delta') return OMITTED_TOOL_OUTPUT_DELTA_FRAME
  if (frame.length <= RUN_STREAM_FRAME_MAX_BYTES) return frame
  let payload: Record<string, unknown>

  try {
    payload = JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>
  } catch {
    return frame
  }
  const kept = Object.entries(payload).map(([field, value]) => {
    const bytes = JSON.stringify(value)?.length ?? 0

    return [
      field,
      field === 'type' || bytes <= REPLAY_FIELD_MAX_BYTES ? value : { omitted: true, bytes },
    ]
  })

  return `data: ${JSON.stringify(Object.fromEntries(kept))}\n\n`
}

/** Once the run has finished, keep its buffer only as long as a reconnect takes. */
export function expireAgentRunMirror(userId: string, streamId: string): void {
  if (!redisEnabled()) return
  const key = streamKey(userId, streamId)

  // Sent after this EXPIRE, the last frames would put the running TTL back.
  sendUnsentFrames(key)
  void withRedis((c) => c.expire(key, FINISHED_RUN_KEY_TTL_SEC))
}
