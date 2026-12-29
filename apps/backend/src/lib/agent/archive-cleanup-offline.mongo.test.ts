import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'

import * as decisions from '@/lib/claude-code-preview/decision-waiter'
import * as runtime from '@/lib/claude-code-preview/session-execution-state'
import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'
import * as observability from '@/lib/observability'

import { stopArchivedTurns } from './archive-cleanup'
import { setConversationArchived } from './db/archive'
import { agentConversations } from './db/shared'

const owner = randomUUID()
const team = randomUUID()
const sessionId = randomUUID()

describe.skipIf(!process.env.TEST_MONGODB_URI)('archiving a Task on an offline computer', () => {
  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertOne({
      sessionId,
      userId: owner,
      teamId: team,
      title: 'Fictional',
      firstMessage: '',
      messageCount: 0,
      createdAt: new Date(Date.now() - 1000),
      lastActiveAt: new Date(Date.now() - 1000),
    })
  })

  afterAll(async () => {
    await agentConversations().deleteMany({ sessionId })
    await closeDb()
  })

  test('is not an error, and leaves nothing waiting on the turn', async () => {
    const cancel = spyOn(runtime, 'cancelConversationRuntime').mockRejectedValue(
      new AppError(409, 'runtime_offline', 'The computer running this agent is offline.'),
    )
    const abandoned = spyOn(decisions, 'abandonPendingPreviewWaits').mockResolvedValue(0)
    const logged = spyOn(observability, 'logError')

    try {
      await setConversationArchived(sessionId, true, { source: 'user' })
      await stopArchivedTurns([sessionId])
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(abandoned).toHaveBeenCalledWith({
        userId: owner,
        sessionId,
        reason: 'turn_cancelled',
      })
      expect(logged).not.toHaveBeenCalled()
    } finally {
      for (const spy of [cancel, abandoned, logged]) spy.mockRestore()
    }
  })

  test.each([
    ['warn', new AppError(404, 'runtime_not_found', 'Agent is not available')],
    ['error', new Error('cancel failed')],
  ] as const)('logs a failed stop as %s', async (level, failure) => {
    const cancel = spyOn(runtime, 'cancelConversationRuntime').mockRejectedValue(failure)
    const logged = spyOn(observability, 'logError')

    try {
      await setConversationArchived(sessionId, true, { source: 'user' })
      await stopArchivedTurns([sessionId])
      expect(logged).toHaveBeenCalledWith(
        'agent.archive_stop_turn.failed',
        failure,
        { session_id: sessionId },
        level,
      )
    } finally {
      for (const spy of [cancel, logged]) spy.mockRestore()
    }
  })
})
