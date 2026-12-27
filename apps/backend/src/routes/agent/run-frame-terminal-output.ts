import { OMITTED_TOOL_OUTPUT_DELTA_FRAME } from '@/lib/agent/run-store/mirror'

import type { AgentRun } from './types'

type LiveToolOutputBucket = { entries: { index: number; bytes: number }[]; totalBytes: number }

const MAX_BUFFERED_TOOL_OUTPUT_BYTES = 64 * 1024
const MAX_BUFFERED_RUN_TOOL_OUTPUT_BYTES = 512 * 1024

function parseFramePayload(frame: string): Record<string, unknown> | null {
  if (!frame.startsWith('data: ')) return null
  try {
    const parsed: unknown = JSON.parse(frame.slice('data: '.length).trimEnd())

    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function toolCallIdFromFrame(frame: string): string | undefined {
  const toolCallId = parseFramePayload(frame)?.toolCallId

  return typeof toolCallId === 'string' && toolCallId ? toolCallId : undefined
}

function evictRunOverflow(
  run: AgentRun,
  map: Map<string, LiveToolOutputBucket>,
  protectedIndex: number,
): void {
  let runTotal = 0

  for (const bucket of map.values()) runTotal += bucket.totalBytes
  while (runTotal > MAX_BUFFERED_RUN_TOOL_OUTPUT_BYTES) {
    let oldestId: string | undefined
    let oldestIndex = Number.POSITIVE_INFINITY

    for (const [id, bucket] of map) {
      const head = bucket.entries[0]

      if (head && head.index !== protectedIndex && head.index < oldestIndex) {
        oldestIndex = head.index
        oldestId = id
      }
    }
    if (oldestId === undefined) break
    const bucket = map.get(oldestId)
    const evicted = bucket?.entries.shift()

    if (!bucket || !evicted) break

    run.frames[evicted.index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME
    bucket.totalBytes -= evicted.bytes
    runTotal -= evicted.bytes
    if (bucket.entries.length === 0) map.delete(oldestId)
  }
}

function boundLiveToolOutputFrames(run: AgentRun, index: number, frame: string): void {
  const payload = parseFramePayload(frame)
  const toolCallId = typeof payload?.toolCallId === 'string' ? payload.toolCallId : ''
  const delta = typeof payload?.delta === 'string' ? payload.delta : undefined

  if (!toolCallId || delta === undefined) {
    run.frames[index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME

    return
  }
  const map = run.liveToolOutputFrames ?? new Map<string, LiveToolOutputBucket>()

  run.liveToolOutputFrames = map
  const bucket: LiveToolOutputBucket = map.get(toolCallId) ?? { entries: [], totalBytes: 0 }

  if (payload?.replace === true) {
    for (const entry of bucket.entries) run.frames[entry.index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME
    bucket.entries = []
    bucket.totalBytes = 0
  }
  const bytes = delta.length

  bucket.entries.push({ index, bytes })
  bucket.totalBytes += bytes
  while (bucket.totalBytes > MAX_BUFFERED_TOOL_OUTPUT_BYTES && bucket.entries.length > 1) {
    const oldest = bucket.entries.shift()

    if (!oldest) break
    run.frames[oldest.index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME
    bucket.totalBytes -= oldest.bytes
  }
  map.set(toolCallId, bucket)
  evictRunOverflow(run, map, index)
}

/** Bounds live `tool-output-delta` frames in `run.frames` and releases them once a tool finishes. */
export function trackLiveToolOutputFrame(
  run: AgentRun,
  frameType: string | undefined,
  index: number,
  frame: string,
): void {
  if (frameType === 'tool-output-delta') {
    boundLiveToolOutputFrames(run, index, frame)
  } else if (frameType === 'tool-output-available' || frameType === 'tool-output-error') {
    releaseLiveToolOutputFrames(run, toolCallIdFromFrame(frame))
  }
}

/** Releases buffered `tool-output-delta` frames for one finished tool or the whole run. */
export function releaseLiveToolOutputFrames(run: AgentRun, toolCallId?: string): void {
  const map = run.liveToolOutputFrames

  if (!map) return
  if (toolCallId !== undefined) {
    const bucket = map.get(toolCallId)

    if (!bucket) return
    for (const entry of bucket.entries) run.frames[entry.index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME
    map.delete(toolCallId)

    return
  }
  for (const bucket of map.values()) {
    for (const entry of bucket.entries) run.frames[entry.index] = OMITTED_TOOL_OUTPUT_DELTA_FRAME
  }
  map.clear()
}
