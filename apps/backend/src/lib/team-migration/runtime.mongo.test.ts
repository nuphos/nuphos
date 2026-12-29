import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'
import { teams, users } from '@/lib/identity/shared'

import { createMigrationArchive } from './archive'
import { exportTeam } from './export'
import { MIGRATION_PARTS } from './format'
import { importTeam } from './import'
import { validateTeamArchive } from './validate'

// An archive of a team that never chose a default agent runtime.
async function archiveWithoutRuntime() {
  const sourceTeamId = new ObjectId().toHexString()
  const rows: Record<string, unknown> = {
    'team.json': { sourceTeamId, name: 'Team', allowedEmailDomains: [], homeLayout: null },
    'members.json': [],
    'not-migrated.json': [],
  }
  const archive = createMigrationArchive({
    format: 'nuphos-team',
    formatVersion: 1,
    backendVersion: 'test',
    sourceTeamId,
    exportedAt: new Date().toISOString(),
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

async function exportAndValidate(teamId: string) {
  const exported = await exportTeam(teamId)

  try {
    await validateTeamArchive(readFileSync(exported.path))
  } finally {
    exported.dispose()
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team archive without an agent runtime', () => {
  const actor = new ObjectId()
  let teamId: string

  beforeAll(async () => {
    await connectDb()
    await users().insertOne({ _id: actor, email: `${randomUUID()}@example.test` } as never)
    const archive = await archiveWithoutRuntime()

    try {
      teamId = (await importTeam(archive, actor.toHexString())).team.id
    } finally {
      archive.dispose()
    }
  })
  afterAll(async () => {
    await db()
      .collection('team_migration_receipts')
      .deleteMany({ teamId: new ObjectId(teamId) })
    await teams().deleteOne({ _id: new ObjectId(teamId) })
    await users().deleteOne({ _id: actor })
    await closeDb()
  })

  test('import leaves the field unset, and the export imports again', async () => {
    const team = await teams().findOne({ _id: new ObjectId(teamId) })

    expect(team).not.toHaveProperty('agentRuntime')
    await exportAndValidate(teamId)
  })

  test('a team already stored with null exports an archive that imports', async () => {
    await teams().updateOne(
      { _id: new ObjectId(teamId) },
      { $set: { agentRuntime: null as never } },
    )
    await exportAndValidate(teamId)
  })
})
