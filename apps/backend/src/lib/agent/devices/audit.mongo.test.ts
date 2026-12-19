// Recording a device command against a real MongoDB: retries of one operation upsert a single
// record through the partial operationId index rather than scanning the collection.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import { listDeviceExecAudit, recordDeviceExecAudit, setupDeviceExecAuditIndexes } from './audit'

const OWNER = new ObjectId().toHexString()
const audit = () => db().collection('agent_device_exec_audit')

async function operationIndexUses(): Promise<number> {
  const [stats] = await audit()
    .aggregate<{ accesses: { ops: number } }>([
      { $indexStats: {} },
      { $match: { name: 'operationId_1' } },
    ])
    .toArray()

  return stats?.accesses.ops ?? 0
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('device command audit', () => {
  beforeAll(async () => {
    await connectDb()
    await setupDeviceExecAuditIndexes()
  })

  afterAll(async () => {
    await audit().deleteMany({ ownerUserId: OWNER })
    await closeDb()
  })

  test('retries of one operation upsert a single record through the operationId index', async () => {
    const operationId = new ObjectId().toHexString()
    const input = {
      operationId,
      ownerUserId: OWNER,
      deviceId: 'computer',
      actorUserId: 'teammate',
      conversationOwnerUserId: 'teammate',
      origin: 'user' as const,
      teamId: 'team',
      sessionId: 'session',
      command: 'git status',
      requestedAt: new Date('2026-11-03T00:00:00Z'),
      finishedAt: null,
      outcome: 'unknown' as const,
    }
    const before = await operationIndexUses()

    await recordDeviceExecAudit(input)
    await recordDeviceExecAudit({
      ...input,
      outcome: 'ok',
      finishedAt: new Date('2026-11-03T00:00:02Z'),
      exitCode: 0,
    })

    expect(await operationIndexUses()).toBe(before + 2)
    expect(await audit().find({ operationId }).toArray()).toMatchObject([
      { outcome: 'ok', durationMs: 2000 },
    ])
  })

  test('one it is shared with reads only what ran in this team for them or in their conversations', async () => {
    const row = (sessionId: string, teamId: string, actor: string, conversationOwner: string) => ({
      operationId: `${OWNER}-${sessionId}`,
      ownerUserId: OWNER,
      deviceId: 'shared',
      actorUserId: actor,
      conversationOwnerUserId: conversationOwner,
      origin: 'user' as const,
      teamId,
      sessionId,
      command: `echo ${sessionId}`,
      requestedAt: new Date('2026-11-04T00:00:00Z'),
      finishedAt: new Date('2026-11-04T00:00:01Z'),
      outcome: 'ok' as const,
    })

    for (const input of [
      row('mine', 'team', 'mate', 'mate'),
      row('for-me', 'team', 'bot', 'mate'),
      row('theirs', 'team', OWNER, OWNER),
      row('elsewhere', 'other', 'mate', 'mate'),
    ])
      await recordDeviceExecAudit(input)
    const read = async (sharedWith?: { userId: string; teamId: string }) =>
      (
        await listDeviceExecAudit(OWNER, 'shared', {
          limit: 10,
          ...(sharedWith ? { sharedWith } : {}),
        })
      ).entries
        .map((entry) => entry.sessionId)
        .sort((a, b) => a.localeCompare(b))

    expect(await read({ userId: 'mate', teamId: 'team' })).toEqual(['for-me', 'mine'])
    expect(await read()).toEqual(['elsewhere', 'for-me', 'mine', 'theirs'])
  })
})
