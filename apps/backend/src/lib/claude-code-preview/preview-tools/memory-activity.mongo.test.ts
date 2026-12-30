// A turn's memory tools can run on another replica than the turn; the finalizer still gets what
// they did. Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { mergePreviewMemoryActivity } from '@/lib/agent/memory-slots/preview-activity-store'
import { createTurnMemoryAccumulator } from '@/lib/agent/memory-slots/turn-accumulator'
import { closeDb, connectDb } from '@/lib/db'

import { previewAiSdkToolSets } from './index'

import type { MemoryTool } from '@/lib/agent/memory-slots/types'

const id = () => new ObjectId().toHexString()

describe.skipIf(!process.env.TEST_MONGODB_URI)('memory tools of a turn', () => {
  beforeAll(connectDb)
  afterAll(closeDb)

  test('what they opened reaches the finalizer of that turn alone', async () => {
    const [userId, teamId, sessionId] = [id(), id(), id()]
    const { memory } = await previewAiSdkToolSets({
      userId,
      teamId,
      sessionId,
      locale: 'en',
      turnKey: 'turn-1',
    })
    const call = (name: string, input: Record<string, unknown>) =>
      (memory![name] as MemoryTool).execute!(input as never, {} as never) as Promise<unknown>

    const saved = (await call('save_memory', {
      scope: 'personal',
      text: 'Reports go out on Monday',
      title: 'Report day',
      tags: [],
      keywords: ['reports'],
      type: 'fact',
    })) as { memoryId: string }

    expect(await call('memory_get', { memoryId: saved.memoryId })).toMatchObject({ ok: true })
    const viewOf = async (turnKey: string) => {
      const accumulator = createTurnMemoryAccumulator({
        providerId: 'native',
        sessionId,
        userId,
        teamId,
        requestId: turnKey,
        emitFrame: () => {},
        recordEvent: () => {},
      })

      await mergePreviewMemoryActivity(accumulator, sessionId, turnKey)

      return [...accumulator.view().fetchedLabels.values()]
    }

    expect(await viewOf('turn-1')).toEqual(['Report day'])
    expect(await viewOf('turn-2')).toEqual([])
  })
})
