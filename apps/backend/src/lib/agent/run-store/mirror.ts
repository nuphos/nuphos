import { randomUUID } from 'node:crypto'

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

// A resume skips by frame count, so a batch must be appended once. When replies are
// lost ioredis sends the unanswered commands again, in their original order and ahead
// of newer ones, so the number of this process' last appended batch is enough.
const APPEND_BATCH_SCRIPT = `
if tonumber(redis.call('GET', KEYS[2]) or '0') >= tonumber(ARGV[1]) then return 0 end
for i = 4, #ARGV, 2 do
  redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[2], '*', 'f', ARGV[i], 's', ARGV[i + 1])
end
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('SET', KEYS[2], ARGV[1], 'EX', ARGV[3])
return 1
`
const lastBatchKey = `atlas:frame-batch:${randomUUID()}`
let batches = 0

/** Fire-and-forget append a frame to the Redis Stream. Order is preserved on a
 *  single ioredis client (pipelined FIFO). The frames of one event-loop turn are
 *  sent together, so a burst costs one command and one op timer. Failures are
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
  batches += 1
  const batch = batches

  // Not a pipeline: when the connection closes, ioredis resends an unanswered
  // command but drops the unanswered rest of a pipeline.
  void withRedis((c) =>
    c.eval(
      APPEND_BATCH_SCRIPT,
      2,
      key,
      lastBatchKey,
      batch,
      RUN_STREAM_MAXLEN,
      RUN_KEY_TTL_SEC,
      ...frames.flatMap(([sessionId, frame]) => [replayFrame(frame), sessionId]),
    ),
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
