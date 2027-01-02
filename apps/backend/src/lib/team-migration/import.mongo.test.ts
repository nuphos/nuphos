import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { closeDb, connectDb, db } from '@/lib/db'
import { teams, users } from '@/lib/identity/shared'
import { teamHomeLayouts } from '@/models'
import { boards } from '@/models/boards'

import { createMigrationArchive } from './archive'
import { MIGRATION_PARTS } from './format'
import { importTeam } from './import'
import { validateTeamArchive } from './validate'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`
const SEALED = `e2e1.1.${'A'.repeat(59)}`

async function archiveWith(
  texts: string[],
  extra: Record<string, unknown> = {},
  skip: readonly string[] = [],
) {
  const now = new Date().toISOString()
  const sourceTeamId =
    (extra['team.json'] as { sourceTeamId: string } | undefined)?.sourceTeamId ??
    new ObjectId().toHexString()
  const userId = new ObjectId().toHexString()
  const rows: Record<string, unknown> = {
    'team.json': { sourceTeamId, name: 'Team', allowedEmailDomains: [], homeLayout: null },
    'members.json': [],
    'not-migrated.json': [],
    'conversations/sessions.ndjson': {
      sessionId: 's',
      userId,
      title: `About ${KEY}`,
      firstMessage: `Use ${KEY}`,
      createdAt: now,
      lastActiveAt: now,
      generalAccess: 'none',
    },
    'conversations/messages.ndjson': {
      sessionId: 's',
      userId,
      messageId: 'm',
      index: 0,
      role: 'user',
      metadata: {
        version: 1,
        source: 'nuphos',
        sentAt: now,
        sender: { type: 'user', id: userId, displayName: `Sender ${KEY}` },
        replyTo: { authorName: 'Someone', text: `quoted ${KEY}` },
      },
      parts: texts.map((text) => ({ type: 'text', text })),
      createdAt: now,
      updatedAt: now,
    },
    ...extra,
  }
  const archive = createMigrationArchive({
    format: 'nuphos-team',
    formatVersion: 1,
    backendVersion: 'test',
    sourceTeamId,
    exportedAt: now,
    parts: {},
    totals: { records: 0, bytes: 0 },
  })

  try {
    for (const name of MIGRATION_PARTS.filter((value) => !skip.includes(value))) {
      const part = archive.part(name)

      for (const row of name.endsWith('.ndjson') ? [rows[name]].flat() : [rows[name]])
        if (row) part.write(row)
      part.end()
    }

    return await validateTeamArchive(readFileSync(archive.finish().path))
  } finally {
    archive.dispose()
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team archive import', () => {
  const actor = new ObjectId()
  const teamIds: string[] = []
  const imported = async (archive: Awaited<ReturnType<typeof archiveWith>>, selfId?: string) => {
    try {
      const { id } = (await importTeam(archive, actor.toHexString(), selfId)).team

      teamIds.push(id)

      return id
    } finally {
      archive.dispose()
    }
  }

  beforeAll(async () => {
    await connectDb()
    await users().insertOne({ _id: actor, email: `${randomUUID()}@example.test` } as never)
  })
  afterAll(async () => {
    for (const teamId of teamIds) {
      const sessions = await agentConversations().find({ teamId }).toArray()

      for (const { sessionId } of sessions) await agentMessages().deleteMany({ sessionId })
      await agentConversations().deleteMany({ teamId })
      await boards().deleteMany({ teamId })
      await teamHomeLayouts().deleteMany({ teamId: new ObjectId(teamId) })
      await db()
        .collection('team_migration_receipts')
        .deleteMany({ teamId: new ObjectId(teamId) })
      await teams().deleteOne({ _id: new ObjectId(teamId) })
    }
    await users().deleteOne({ _id: actor })
    await closeDb()
  })

  test('the text of a conversation and its messages is masked as it is stored', async () => {
    const teamId = await imported(await archiveWith([`token ${KEY} end`, SEALED]))
    const session = await agentConversations().findOne({ teamId })
    const message = await agentMessages().findOne({ sessionId: session!.sessionId })

    expect([session!.title, session!.firstMessage]).toEqual([
      'About [REDACTED:github-token]',
      'Use [REDACTED:github-token]',
    ])
    expect(JSON.stringify(message)).not.toContain(KEY)
    expect(message!.parts.slice(1)).toEqual([
      { type: 'text', text: 'token [REDACTED:github-token] end' },
      { type: 'text', text: SEALED },
    ])
  })

  test('a Board arrives with its items, unscheduled runners and home pins', async () => {
    const now = new Date().toISOString()
    const sourceTeamId = new ObjectId().toHexString()
    const boardId = new ObjectId().toHexString()
    const runnerId = new ObjectId().toHexString()
    const selfId = new ObjectId().toHexString()
    const teamId = await imported(
      await archiveWith(['hi'], {
        'members.json': [
          {
            sourceUserId: selfId,
            name: 'Importer',
            email: 'importer@example.test',
            role: 'ADMINISTRATOR',
            joinedAt: now,
            removedAt: null,
          },
        ],
        'team.json': {
          sourceTeamId,
          name: 'Team',
          allowedEmailDomains: [],
          homeLayout: {
            team: true,
            panels: [],
            runners: [{ boardId, itemId: runnerId }],
            grid: [{ i: `runner:${boardId}/${runnerId}`, x: 0, y: 0, w: 4, h: 4 }],
          },
        },
        'work/boards.ndjson': {
          _id: boardId,
          createdAt: now,
          updatedAt: now,
          title: 'Board',
          html: '<p></p>',
          botId: null,
        },
        'work/board-rows.ndjson': [
          { kind: 'item', boardId, id: runnerId, version: 2, dataJson: '{"a":1}' },
          {
            kind: 'runner',
            boardId,
            id: runnerId,
            code: 'emit()',
            authoredBy: selfId,
            createdAt: now,
            updatedAt: now,
          },
        ],
      }),
      selfId,
    )
    const board = (await boards().findOne({ teamId }))!
    const home = await teamHomeLayouts().findOne({ teamId: new ObjectId(teamId), userId: null })

    expect(board.createdBy).toBe(actor.toHexString())
    expect(board.items).toEqual([{ id: runnerId, version: 2, dataJson: '{"a":1}' }])
    expect(board.runners![0]).toMatchObject({ id: runnerId, code: 'emit()', cadence: null })
    expect(board.runners![0]!.authoredBy).not.toBe(actor.toHexString())
    expect(home!.layout.runners).toEqual([{ boardId: board._id.toHexString(), itemId: runnerId }])
    expect(home!.layout.grid![0]!.i).toBe(`runner:${board._id.toHexString()}/${runnerId}`)
  })

  test('a Dashboard in an archive arrives as a Board that waits for a save', async () => {
    const now = new Date().toISOString()
    const sourceTeamId = new ObjectId().toHexString()
    const dashboardId = new ObjectId().toHexString()
    const panelId = new ObjectId().toHexString()
    const selfId = new ObjectId().toHexString()
    const teamId = await imported(
      await archiveWith(['hi'], {
        'members.json': [
          {
            sourceUserId: selfId,
            name: 'Importer',
            email: 'importer@example.test',
            role: 'ADMINISTRATOR',
            joinedAt: now,
            removedAt: null,
          },
        ],
        'team.json': {
          sourceTeamId,
          name: 'Team',
          allowedEmailDomains: [],
          homeLayout: {
            team: true,
            panels: [{ dashboardId, panelId }],
            grid: [{ i: `panel:${dashboardId}/${panelId}`, x: 0, y: 0, w: 4, h: 4 }],
          },
        },
        'work/dashboards.ndjson': {
          id: dashboardId,
          teamId: sourceTeamId,
          name: 'Costs',
          layout: [{ panelId, x: 0, y: 0, w: 6, h: 4 }],
          timeRange: { periodStart: now, periodEnd: now, granularity: null },
          rangePreset: 'last7',
          cadence: 'daily',
          createdBy: selfId,
          createdAt: now,
          updatedAt: now,
        },
        'work/panels.ndjson': {
          _id: panelId,
          dashboardId,
          title: 'Spend',
          kind: 'chart',
          scriptVersion: 1,
          versions: [
            { version: 1, code: 'emit()', codeHash: 'h', authoredBy: selfId, createdAt: now },
          ],
          createdBy: selfId,
          createdAt: now,
          updatedAt: now,
        },
      }),
      selfId,
    )
    const board = (await boards().findOne({ teamId }))!
    const home = await teamHomeLayouts().findOne({ teamId: new ObjectId(teamId), userId: null })
    const runner = board.runners![0]!
    const boardId = board._id.toHexString()

    expect(board.title).toBe('Costs')
    expect(runner).toMatchObject({ cadence: null })
    expect(runner.code).toEndWith('emit()')
    expect(runner.authoredBy).not.toBe(actor.toHexString())
    expect(home!.layout.panels).toEqual([])
    expect(home!.layout.runners).toEqual([{ boardId, itemId: runner.id }])
    expect(home!.layout.grid![0]!.i).toBe(`runner:${boardId}/${runner.id}`)
  })

  test('an archive exported before Boards were carried still imports', async () => {
    const teamId = await imported(
      await archiveWith(['hi'], {}, ['work/boards.ndjson', 'work/board-rows.ndjson']),
    )

    expect(await boards().countDocuments({ teamId })).toBe(0)
  })

  test('a bad Board row or a card without a runner is refused', async () => {
    const now = new Date().toISOString()
    const boardId = new ObjectId().toHexString()
    const board = {
      _id: boardId,
      createdAt: now,
      updatedAt: now,
      title: 'Board',
      html: '',
      botId: null,
    }
    const item = { kind: 'item', boardId, id: 'i', version: 1, dataJson: '{}' }
    const runner = {
      kind: 'runner',
      boardId,
      id: new ObjectId().toHexString(),
      code: 'emit()',
      authoredBy: new ObjectId().toHexString(),
      createdAt: now,
      updatedAt: now,
    }
    const sourceTeamId = new ObjectId().toHexString()
    const home = {
      sourceTeamId,
      name: 'Team',
      allowedEmailDomains: [],
      homeLayout: { team: true, panels: [], runners: [{ boardId, itemId: 'i' }] },
    }

    for (const extra of [
      { 'work/board-rows.ndjson': [{ ...item, dataJson: 'not json' }] },
      { 'work/board-rows.ndjson': [{ ...item, dataJson: '[]' }] },
      { 'work/board-rows.ndjson': [{ ...item, version: 0 }] },
      { 'work/board-rows.ndjson': [item], 'team.json': home },
      { 'work/board-rows.ndjson': [{ ...runner, id: 'not-an-id' }] },
      { 'work/board-rows.ndjson': [{ ...runner, code: '' }] },
      { 'work/board-rows.ndjson': [{ ...runner, authoredBy: '' }] },
      { 'work/board-rows.ndjson': [runner, runner] },
    ])
      await expect(archiveWith(['hi'], { 'work/boards.ndjson': board, ...extra })).rejects.toThrow(
        'Cannot import team ZIP',
      )

    const second = { ...board, _id: new ObjectId().toHexString() }

    await expect(
      archiveWith(['hi'], {
        'work/boards.ndjson': [board, second],
        'work/board-rows.ndjson': [runner, { ...runner, boardId: second._id }],
      }),
    ).rejects.toThrow('duplicate runner id')
  })
})
