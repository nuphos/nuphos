import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'
import { AppError } from '@/lib/errors'
import { teams } from '@/lib/identity/shared'
import { boardWakes } from '@/models/board-wakes'
import { boards } from '@/models/boards'

import { confirmBoardWake, getBoardWake, getBoardWakeTarget } from './board-wake'
import { recordBoardWakeOutcomes } from './board-wake-outcome'
import { agentConversations } from './db'

import type { PendingUserMessage } from './pending-messages'

const team = new ObjectId()
const teamId = team.toHexString()
const owner = new ObjectId()
const actorId = owner.toHexString()
const other = new ObjectId()
const botId = randomUUID()
const boardId = new ObjectId()
const scope = { teamId, boardId, actorId }
const input = () => ({ requestId: randomUUID(), botId, action: 'Review', itemIds: ['card-1'] })
const consumeQuota = async () => {
  /* Within the limit. */
}
const refuse = {
  consumeQuota,
  deliver: () => Promise.reject(new Error('A refused wake must not dispatch')),
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Board wake confirmations on MongoDB', () => {
  beforeAll(async () => {
    await connectDb()
    const now = new Date()

    await teams().insertOne({
      _id: team,
      name: 'Wake fixtures',
      avatarUrl: '',
      contactEmails: [],
      ownerID: other,
      members: [
        { userId: other, role: 'ADMINISTRATOR', joinedAt: now },
        { userId: owner, role: 'EDITOR', joinedAt: now },
      ],
      createdAt: now,
      updatedAt: now,
    })
    await agentConversations().insertOne({
      sessionId: botId,
      teamId,
      userId: actorId,
      avatar: '07-ada',
      title: 'Fixture Bot',
      firstMessage: '',
      messageCount: 0,
      createdAt: now,
      lastActiveAt: now,
    })
    await boards().insertOne({
      _id: boardId,
      teamId,
      botId,
      title: 'Fixture Board',
      html: '',
      items: [{ id: 'card-1', version: 1, dataJson: '{"title":"Fixture card"}' }],
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    await boardWakes().deleteMany({ teamId })
    await boards().deleteOne({ _id: boardId })
    await agentConversations().deleteOne({ sessionId: botId })
    await teams().deleteOne({ _id: team })
    await closeDb()
  })

  test('a member downgraded while the host confirmation is open cannot send', async () => {
    const proposed = input()

    await teams().updateOne(
      { _id: team, 'members.userId': owner },
      {
        $set: { 'members.$.role': 'VIEWER' },
      },
    )
    try {
      await expect(confirmBoardWake(scope, proposed, refuse)).rejects.toMatchObject({
        code: 'board_wake_forbidden',
      })
      await expect(getBoardWake(scope, proposed.requestId)).rejects.toMatchObject({
        code: 'board_wake_not_found',
      })
    } finally {
      await teams().updateOne(
        { _id: team, 'members.userId': owner },
        {
          $set: { 'members.$.role': 'EDITOR' },
        },
      )
    }
  })

  test('sharing the Board does not grant access to the Bot', async () => {
    await expect(
      confirmBoardWake({ ...scope, actorId: other.toHexString() }, input(), refuse),
    ).rejects.toMatchObject({
      code: 'board_wake_forbidden',
    })
    await expect(
      getBoardWakeTarget({ ...scope, actorId: other.toHexString() }),
    ).rejects.toMatchObject({ code: 'board_wake_forbidden' })
    await expect(getBoardWakeTarget(scope)).resolves.toEqual({ botId, botName: 'Fixture Bot' })
  })

  test('what the person confirmed must still be what the Board holds', async () => {
    await expect(
      confirmBoardWake(scope, { ...input(), botId: randomUUID() }, refuse),
    ).rejects.toMatchObject({
      code: 'board_wake_target_changed',
    })
    await expect(
      confirmBoardWake(scope, { ...input(), itemIds: [randomUUID()] }, refuse),
    ).rejects.toMatchObject({
      code: 'board_wake_items_changed',
    })
  })

  test('concurrent confirms dispatch once and the queued worker completes the receipt', async () => {
    const proposed = input()
    const messages: PendingUserMessage[] = []
    const deliver = async (_bot: unknown, _team: string, id: string, renderedText: string) => {
      messages.push({
        id,
        renderedText,
        source: 'agent.resource',
        receivedAt: new Date().toISOString(),
      })

      return { status: 'queued' as const, run: Promise.resolve(undefined) }
    }
    const results = await Promise.all([
      confirmBoardWake(scope, proposed, { deliver, consumeQuota }),
      confirmBoardWake(scope, proposed, { deliver, consumeQuota }),
    ])

    expect(results.map(({ status }) => status)).toEqual(['queued', 'queued'])
    expect(messages).toHaveLength(1)
    expect(messages[0]?.renderedText).toContain(
      JSON.stringify({
        boardId: boardId.toHexString(),
        action: 'Review',
        itemIds: ['card-1'],
      }),
    )
    await expect(
      confirmBoardWake(scope, { ...proposed, action: 'Different' }, { deliver, consumeQuota }),
    ).rejects.toMatchObject({
      code: 'board_wake_request_conflict',
    })
    await recordBoardWakeOutcomes({ teamId, targetSessionId: botId }, messages, 'delivered')
    await expect(getBoardWake(scope, proposed.requestId)).resolves.toMatchObject({
      status: 'delivered',
    })
    await expect(
      getBoardWake({ ...scope, actorId: other.toHexString() }, proposed.requestId),
    ).rejects.toMatchObject({
      code: 'board_wake_not_found',
    })
  })

  test('a wake over the limit is refused before it leaves a receipt', async () => {
    const proposed = input()
    const limited = {
      ...refuse,
      consumeQuota: () => Promise.reject(new AppError(429, 'rate_limited', 'Too many')),
    }

    await expect(confirmBoardWake(scope, proposed, limited)).rejects.toMatchObject({
      code: 'rate_limited',
    })
    await expect(getBoardWake(scope, proposed.requestId)).rejects.toMatchObject({
      code: 'board_wake_not_found',
    })
  })

  test('a wake cut off after it was counted as delivered ends as failed', async () => {
    const proposed = input()
    const messages: PendingUserMessage[] = []
    const deliver = async (_bot: unknown, _team: string, id: string, renderedText: string) => {
      messages.push({
        id,
        renderedText,
        source: 'agent.resource',
        receivedAt: new Date().toISOString(),
      })

      return { status: 'started' as const, run: Promise.resolve(undefined) }
    }

    await confirmBoardWake(scope, proposed, { deliver, consumeQuota })
    for (const status of ['delivered', 'failed', 'delivered'] as const)
      await recordBoardWakeOutcomes({ teamId, targetSessionId: botId }, messages, status)
    await expect(getBoardWake(scope, proposed.requestId)).resolves.toMatchObject({
      status: 'failed',
    })
  })

  test('dispatch failure is reported and the same confirmation cannot send again', async () => {
    const proposed = input()
    let attempts = 0
    const deliver = async () => {
      attempts += 1
      throw new Error('Synthetic dispatch refusal')
    }

    for (let n = 0; n < 2; n += 1) {
      await expect(
        confirmBoardWake(scope, proposed, { deliver, consumeQuota }),
      ).resolves.toMatchObject({
        status: 'failed',
      })
    }
    expect(attempts).toBe(1)
  })
})
