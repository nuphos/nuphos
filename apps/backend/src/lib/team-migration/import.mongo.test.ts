import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { agentConversations, agentMessages } from '@/lib/agent/db/shared'
import { closeDb, connectDb, db } from '@/lib/db'
import { teams, users } from '@/lib/identity/shared'

import { createMigrationArchive } from './archive'
import { MIGRATION_PARTS } from './format'
import { importTeam } from './import'
import { validateTeamArchive } from './validate'

const KEY = `ghp_${'A1b2C3d4E'.repeat(4)}`
const SEALED = `e2e1.1.${'A'.repeat(59)}`

async function archiveWith(texts: string[]) {
  const now = new Date().toISOString()
  const sourceTeamId = new ObjectId().toHexString()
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
    for (const name of MIGRATION_PARTS) {
      const part = archive.part(name)

      if (rows[name]) part.write(rows[name])
      part.end()
    }

    return await validateTeamArchive(readFileSync(archive.finish().path))
  } finally {
    archive.dispose()
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team archive import', () => {
  const actor = new ObjectId()
  let teamId: string | undefined

  beforeAll(async () => {
    await connectDb()
    await users().insertOne({ _id: actor, email: `${randomUUID()}@example.test` } as never)
  })
  afterAll(async () => {
    if (teamId) {
      const sessions = await agentConversations().find({ teamId }).toArray()

      for (const { sessionId } of sessions) await agentMessages().deleteMany({ sessionId })
      await agentConversations().deleteMany({ teamId })
      await db()
        .collection('team_migration_receipts')
        .deleteMany({ teamId: new ObjectId(teamId) })
      await teams().deleteOne({ _id: new ObjectId(teamId) })
    }
    await users().deleteOne({ _id: actor })
    await closeDb()
  })

  test('the text of a conversation and its messages is masked as it is stored', async () => {
    const archive = await archiveWith([`token ${KEY} end`, SEALED])

    try {
      teamId = (await importTeam(archive, actor.toHexString())).team.id
    } finally {
      archive.dispose()
    }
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
})
