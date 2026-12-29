import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { teamMemories } from '@/lib/agent/memory-native/store/shared'
import { closeDb, connectDb, db } from '@/lib/db'
import { teams, users } from '@/lib/identity/shared'

import { createMigrationArchive } from './archive'
import { exportTeam } from './export'
import { MIGRATION_PARTS } from './format'
import { importTeam } from './import'
import { validateTeamArchive } from './validate'

async function archiveWithCapsule() {
  const now = new Date().toISOString()
  const sourceTeamId = new ObjectId().toHexString()
  const rows: Record<string, unknown> = {
    'team.json': {
      sourceTeamId,
      name: 'Team',
      allowedEmailDomains: [],
      agentRuntime: 'codex',
      homeLayout: null,
    },
    'members.json': [],
    'not-migrated.json': [],
    'knowledge/memories.ndjson': {
      kind: 'playbook',
      _id: new ObjectId().toHexString(),
      lineageId: 'lineage',
      status: 'active',
      revision: 1,
      createdBy: 'author',
      createdAt: now,
      updatedAt: now,
      gene: { title: 'T', triggerSignals: [], traps: [], doNotUseWhen: [], investigationPath: [] },
      capsules: [
        {
          outcome: 'confirmed',
          problem: 'P',
          actions: [],
          verification: [],
          conversationId: '',
          planId: 'plan',
          toolCallIds: [],
          authorUserId: 'author',
          observedAt: now,
          sourceMemoryIds: ['memory'],
        },
      ],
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

describe.skipIf(!process.env.TEST_MONGODB_URI)('team archive with a playbook capsule', () => {
  const actor = new ObjectId()
  const teamIds: string[] = []

  async function importArchive(archive: Awaited<ReturnType<typeof validateTeamArchive>>) {
    try {
      const { id } = (await importTeam(archive, actor.toHexString())).team

      teamIds.push(id)

      return id
    } finally {
      archive.dispose()
    }
  }

  async function exportAndImport(teamId: string) {
    const exported = await exportTeam(teamId)

    try {
      await importArchive(await validateTeamArchive(readFileSync(exported.path)))
    } finally {
      exported.dispose()
    }
  }

  beforeAll(async () => {
    await connectDb()
    await users().insertOne({ _id: actor, email: `${randomUUID()}@example.test` } as never)
    await importArchive(await archiveWithCapsule())
  })
  afterAll(async () => {
    for (const teamId of teamIds) {
      await teamMemories().deleteMany({ teamId })
      await db()
        .collection('team_migration_receipts')
        .deleteMany({ teamId: new ObjectId(teamId) })
      await teams().deleteOne({ _id: new ObjectId(teamId) })
    }
    await users().deleteOne({ _id: actor })
    await closeDb()
  })

  test('import leaves the dropped references unset, and the export imports again', async () => {
    const playbook = await teamMemories().findOne({ teamId: teamIds[0]! })

    expect(playbook!.capsules[0]).not.toHaveProperty('planId')
    expect(playbook!.capsules[0]).not.toHaveProperty('sourceMemoryIds')
    await exportAndImport(teamIds[0]!)
  })

  test('a capsule already stored with nulls exports an archive that imports', async () => {
    await teamMemories().updateOne(
      { teamId: teamIds[0]! },
      { $set: { 'capsules.0.planId': null, 'capsules.0.sourceMemoryIds': null } as never },
    )
    await exportAndImport(teamIds[0]!)
  })
})
