import { readFileSync } from 'node:fs'

import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { unzipSync } from 'fflate'
import { ObjectId } from 'mongodb'

import { mongo } from '@/lib/db'
import { useDb } from '@/lib/test/doubles/db'
import { useSkillStoreService } from '@/lib/test/doubles/skill-store-service'

import { exportTeam } from './export'
import { importSchemas } from './import-schemas'

const teamId = '000000000000000000000001'
const otherTeam = '000000000000000000000002'
const userId = new ObjectId('000000000000000000000003')
const now = new Date('2026-11-13T00:00:00Z')
let records: Record<string, Record<string, unknown>[]> = {}
let snapshots = 0
const equal = (a: unknown, b: unknown) => String(a) === String(b)

function matches(row: Record<string, unknown>, query: Record<string, unknown>): boolean {
  return Object.entries(query).every(([key, value]) => {
    if (key === '$or')
      return (value as Record<string, unknown>[]).some((part) => matches(row, part))
    if (value && typeof value === 'object' && !(value instanceof ObjectId)) {
      if ('$exists' in value) return (row[key] !== undefined) === value.$exists
      if ('$ne' in value) return !equal(row[key], value.$ne)
      if ('$nin' in value) return !(value.$nin as unknown[]).some((id) => equal(row[key], id))
    }

    return equal(row[key], value)
  })
}
const database = {
  collection(name: string) {
    return {
      async findOne(query: Record<string, unknown>) {
        return records[name]?.find((row) => matches(row, query)) ?? null
      },
      find(query: Record<string, unknown>, options: { session?: unknown }) {
        expect(options.session).toBeDefined()
        const rows = records[name]?.filter((row) => matches(row, query)) ?? []
        const cursor = {
          sort: () => cursor,
          close: async () => {},
          async *[Symbol.asyncIterator]() {
            yield* rows
          },
        }

        return cursor
      },
    }
  },
}

useDb({ db: () => database })
useSkillStoreService({ isSkillsStoreConfigured: () => false })
const snapshot = spyOn(mongo, 'startSession').mockImplementation((options) => {
  expect(options?.snapshot).toBe(true)
  snapshots++

  return { endSession: async () => {} } as ReturnType<typeof mongo.startSession>
})

afterAll(() => snapshot.mockRestore())
beforeEach(() => {
  snapshots = 0
  records = {
    teams: [
      {
        _id: new ObjectId(teamId),
        name: 'Source',
        members: [{ userId, role: 'ADMINISTRATOR', joinedAt: now }],
        billing: { secret: 'EXCLUDED' },
      },
    ],
    users: [{ _id: userId, email: 'member@example.com', name: 'Member', passwordHash: 'EXCLUDED' }],
    agent_conversations: [
      {
        sessionId: 's',
        teamId,
        userId: String(userId),
        title: 'Ours',
        firstMessage: 'Hello',
        createdAt: now,
        lastActiveAt: now,
        runtimeOperation: { token: 'EXCLUDED' },
      },
      {
        sessionId: 'other',
        teamId: otherTeam,
        userId: String(userId),
        title: 'OTHER-TEAM',
        firstMessage: 'OTHER-TEAM',
        createdAt: now,
        lastActiveAt: now,
      },
    ],
    agent_messages: [
      {
        sessionId: 's',
        userId: String(userId),
        messageId: 'm',
        index: 0,
        role: 'user',
        parts: [
          { type: 'text', text: 'Our words' },
          { type: 'tool-result', result: 'EXCLUDED' },
        ],
        createdAt: now,
        updatedAt: now,
      },
      {
        sessionId: 'other',
        userId: String(userId),
        messageId: 'm2',
        index: 0,
        role: 'user',
        parts: [{ type: 'text', text: 'OTHER-TEAM' }],
        createdAt: now,
        updatedAt: now,
      },
    ],
    agent_memories: [
      {
        _id: new ObjectId(),
        teamId,
        scope: 'personal',
        text: 'PERSONAL',
        type: 'fact',
        source: 'save_memory',
        categories: [],
        conversationId: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    agent_triggers: [
      {
        _id: new ObjectId(),
        teamId,
        userId: String(userId),
        targetSessionId: 's',
        name: 'Trigger',
        triggerType: 'webhook',
        messageTemplate: 'Check',
        enabled: true,
        webhookSecret: 'EXCLUDED',
        createdAt: now,
        updatedAt: now,
      },
    ],
  }
})

test('real exporter scopes conversation children and knowledge, excludes structured secrets, keeps owning trigger id', async () => {
  const archive = await exportTeam(teamId)

  try {
    const entries = unzipSync(readFileSync(archive.path))
    const text = Object.values(entries)
      .map((value) => Buffer.from(value).toString())
      .join('\n')

    expect(text).toContain('Our words')
    expect(text).not.toContain('EXCLUDED')
    expect(text).not.toContain('OTHER-TEAM')
    expect(text).not.toContain('PERSONAL')
    expect(snapshots).toBe(1)
    const trigger = JSON.parse(Buffer.from(entries['work/triggers.ndjson']!).toString())

    expect(trigger.targetSessionId).toBe('s')
    expect(trigger.enabled).toBe(false)
  } finally {
    archive.dispose()
  }
})

test('an email or calendar Trigger stays behind and is listed to recreate', async () => {
  const watcher = new ObjectId()

  records.agent_triggers!.push({
    _id: watcher,
    teamId,
    userId: String(userId),
    targetSessionId: 's',
    name: 'ACCOUNT-EVENT',
    triggerType: 'composio',
    messageTemplate: 'Summarize',
    enabled: true,
    composio: { event: 'gmail.new_message', connectedAccountId: 'ca_1', config: {} },
    createdAt: now,
    updatedAt: now,
  })
  const archive = await exportTeam(teamId)

  try {
    const entries = unzipSync(readFileSync(archive.path))
    const triggers = Buffer.from(entries['work/triggers.ndjson']!).toString()
    const report = JSON.parse(Buffer.from(entries['not-migrated.json']!).toString()) as {
      category: string
      sourceId?: string
    }[]

    expect(triggers).toContain('Trigger')
    expect(triggers).not.toContain('ACCOUNT-EVENT')
    expect(report).toContainEqual(
      expect.objectContaining({ category: 'account-event-trigger', sourceId: String(watcher) }),
    )
  } finally {
    archive.dispose()
  }
})

test('personal and converted dashboards and their panels stay out of a team export', async () => {
  const dashboard = (name: string, visibility?: 'personal') => ({
    _id: new ObjectId(),
    teamId: new ObjectId(teamId),
    name,
    layout: [],
    timeRange: { periodStart: now, periodEnd: now },
    ...(visibility ? { visibility } : {}),
    createdBy: String(userId),
    createdAt: now,
    updatedAt: now,
  })
  const shared = dashboard('TEAM-DASHBOARD')
  // Its Board carries it (#7457).
  const converted = { ...dashboard('CONVERTED-DASHBOARD'), convertedAt: now }
  const personal = dashboard('PERSONAL-DASHBOARD', 'personal')

  records.cost_dashboards = [shared, converted, personal]
  records.cost_panels = [
    {
      _id: new ObjectId(),
      teamId: new ObjectId(teamId),
      dashboardId: personal._id,
      title: 'PERSONAL-PANEL',
    },
  ]
  const archive = await exportTeam(teamId)

  try {
    const entries = unzipSync(readFileSync(archive.path))
    const dashboards = Buffer.from(entries['work/dashboards.ndjson']!).toString()
    const panels = Buffer.from(entries['work/panels.ndjson']!).toString()

    expect(dashboards).toContain('TEAM-DASHBOARD')
    expect(dashboards).not.toContain('PERSONAL-DASHBOARD')
    expect(dashboards).not.toContain('CONVERTED-DASHBOARD')
    expect(dashboards).not.toContain('visibility')
    // It has no Board here, so it does not leave in either form.
    expect(Buffer.from(entries['not-migrated.json']!).toString()).toContain(String(converted._id))
    const imported = importSchemas['work/dashboards.ndjson']!

    for (const line of dashboards.trim().split('\n')) imported.parse(JSON.parse(line))
    expect(panels).not.toContain('PERSONAL-PANEL')
  } finally {
    archive.dispose()
  }
})

test('team Boards leave with their items and runners; private and member-shared ones stay', async () => {
  const board = (title: string, visibility?: 'private' | 'members') => ({
    _id: new ObjectId(),
    teamId,
    title,
    html: '<p></p>',
    botId: null,
    ...(visibility ? { visibility } : {}),
    items: [{ id: 'item', version: 1, dataJson: `{"of":"${title}"}` }],
    createdAt: now,
    updatedAt: now,
  })
  const shared = {
    ...board('TEAM-BOARD'),
    runners: [
      {
        id: new ObjectId().toHexString(),
        code: 'emit()',
        cadence: 'daily',
        nextRunAt: now,
        credentialAccess: { secret: 'EXCLUDED' },
        authoredBy: String(userId),
        createdAt: now,
        updatedAt: now,
      },
    ],
  }
  const members = board('MEMBERS-BOARD', 'members')

  records.boards = [shared, board('PRIVATE-BOARD', 'private'), members]
  const archive = await exportTeam(teamId)

  try {
    const entries = unzipSync(readFileSync(archive.path))
    const text = (name: string) => Buffer.from(entries[name]!).toString()
    const rows = text('work/board-rows.ndjson')

    for (const name of ['work/boards.ndjson', 'work/board-rows.ndjson'] as const) {
      expect(text(name)).not.toContain('PRIVATE-BOARD')
      expect(text(name)).not.toContain('MEMBERS-BOARD')
      for (const line of text(name).trim().split('\n')) importSchemas[name]!.parse(JSON.parse(line))
    }
    expect(text('work/boards.ndjson')).toContain('TEAM-BOARD')
    expect(rows).toContain('emit()')
    expect(rows).not.toContain('EXCLUDED')
    expect(rows).not.toContain('daily')
    expect(text('not-migrated.json')).toContain(String(members._id))
  } finally {
    archive.dispose()
  }
})

test('a converted dashboard is reported when its Board does not leave with the team', async () => {
  const board = (visibility?: 'private' | 'members', deletedAt?: Date) => ({
    _id: new ObjectId(),
    teamId,
    title: 'Board',
    html: '',
    botId: null,
    items: [],
    ...(visibility ? { visibility } : {}),
    ...(deletedAt ? { deletedAt } : {}),
    createdAt: now,
    updatedAt: now,
  })
  const shared = board()
  const gone = [board('private'), board('members'), board(undefined, now)]

  records.boards = [shared, ...gone]
  records.cost_dashboards = [shared, ...gone].map(({ _id }) => ({
    _id,
    teamId: new ObjectId(teamId),
    convertedAt: now,
  }))
  const archive = await exportTeam(teamId)

  try {
    const entries = unzipSync(readFileSync(archive.path))
    const report = JSON.parse(Buffer.from(entries['not-migrated.json']!).toString()) as {
      category: string
      sourceId?: string
    }[]

    expect(
      report.filter((row) => row.category === 'converted-dashboard').map((row) => row.sourceId),
    ).toEqual(gone.map(({ _id }) => String(_id)))
  } finally {
    archive.dispose()
  }
})

test('snapshot source failures reject the entire export', async () => {
  delete records.teams
  await expect(exportTeam(teamId)).rejects.toThrow('Team not found')
})
