// GET /teams/:teamId/usage/query against a real MongoDB: grouping, filters, the
// Bot/Task join, who may see whose usage, and summed slots reading as their records.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import { agentConversations } from './db'
import { agentTokenUsage } from './token-usage'
import { usageNames } from './usage-names'
import { OTHERS_PRIVATE, queryTeamUsage } from './usage-query'
import { sumUsageSlots, usageSlots } from './usage-slots'

import type { UsageQuery } from './usage-query'

const TEAM = new ObjectId().toHexString()
const ADMIN = new ObjectId().toHexString()
const MEMBER = new ObjectId().toHexString()
const BOT = `${TEAM}-bot`
const TASK = `${TEAM}-task`
const OWN = `${TEAM}-own`
const at = new Date('2026-11-17T10:00:00Z')

/** One model call's rows, as the turn recorder writes them. */
function turn(sessionId: string, userId: string, modelId: string, total: number, actor?: string) {
  const base = {
    sessionId,
    userId,
    teamId: TEAM,
    operation: 'agent.turn',
    source: 'agent-runtime' as const,
    accounting: 'upstream_reported' as const,
    provider: 'claude-code',
    modelId,
    createdAt: at,
    ...(actor ? { actorUserId: actor } : {}),
  }
  const row = (kind: 'step_total' | 'input' | 'output', tokens: Record<string, number>) => ({
    ...base,
    recordId: new ObjectId().toHexString(),
    kind,
    tokens,
  })

  return [
    row('step_total', { totalTokens: total }),
    row('input', { inputTokens: total - 10 }),
    row('output', { outputTokens: 10 }),
  ]
}

const pick = (values: string[], n: number) => values[n % values.length]!

/** Three days of a team's usage from `start`, a model call every 37 minutes, across members,
 *  models, providers, runtimes, computers, Triggers, sources, outcomes and conversations, some
 *  never recorded. */
function spreadUsage(team: string, start: Date) {
  return Array.from({ length: 3 * 39 }, (_, n) => {
    const base = {
      sessionId: pick(
        ['a', 'b', 'c', 'd', 'e'].map((c) => `${TEAM}-${c}`),
        n,
      ),
      userId: pick([MEMBER, ADMIN], n),
      teamId: team,
      operation: 'agent.turn',
      source: 'agent-runtime' as const,
      accounting: 'upstream_reported' as const,
      provider: pick(['claude-code', 'codex', 'gemini'], n),
      modelId: pick(['opus', 'haiku', 'gpt-5', 'flash'], n),
      createdAt: new Date(start.getTime() + n * 37 * 60_000 + (n % 7) * 1000),
      ...(n % 3 ? { actorUserId: n % 4 ? ADMIN : MEMBER } : {}),
      ...(n % 4 ? { runtimeId: pick(['rt-0', 'rt-1'], n) } : {}),
      ...(n % 5 ? { deviceId: pick(['pc-0', 'pc-1', 'pc-2'], n) } : {}),
      ...(n % 6 ? {} : { triggerId: pick(['tr-0', 'tr-1'], n), turnSource: 'agent.trigger' }),
      ...(n % 7 ? { finishReason: pick(['max_tokens', 'end_turn'], n) } : {}),
    }
    const kinds = [
      ['step_total', { totalTokens: 1000 + n }],
      ['input', { inputTokens: 600 + n, cachedInputTokens: 100, cacheWriteTokens: n }],
      ['output', { outputTokens: 300 }],
      ['thinking', { reasoningTokens: 100 + n }],
    ] as const

    return kinds.map(([kind, tokens]) => ({
      ...base,
      recordId: new ObjectId().toHexString(),
      kind,
      tokens,
    }))
  }).flat()
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('team usage query', () => {
  const day = { from: new Date('2026-11-17T00:00:00Z'), to: new Date('2026-11-18T00:00:00Z') }

  beforeAll(async () => {
    await connectDb()
    await agentConversations().insertMany([
      { sessionId: BOT, teamId: TEAM, userId: ADMIN, title: 'Bot', avatar: '05-rembrandt' },
      { sessionId: TASK, teamId: TEAM, userId: ADMIN, title: 'Task', parentSessionId: BOT },
      { sessionId: OWN, teamId: TEAM, userId: MEMBER, title: 'Own' },
    ] as never)
    await agentTokenUsage().insertMany([
      ...turn(BOT, ADMIN, 'opus', 1000, ADMIN),
      ...turn(TASK, ADMIN, 'haiku', 300, ADMIN),
      // A teammate's message in the admin's Bot: the admin's usage, sent by the teammate.
      ...turn(BOT, ADMIN, 'opus', 70, MEMBER),
      // Recorded before senders were: the owner stands in.
      ...turn(OWN, MEMBER, 'opus', 50),
    ])
  })

  afterAll(async () => {
    // Reads sum the slots they find unsummed in the background; let them finish first.
    await Promise.all(
      ['', '-private', '-groupings', '-prices'].map((suffix) =>
        sumUsageSlots(`${TEAM}${suffix}`, day.from, day.to),
      ),
    )
    const ours = { $regex: `^${TEAM}` }

    await agentTokenUsage().deleteMany({ teamId: ours })
    await agentConversations().deleteMany({ teamId: ours })
    await usageSlots().deleteMany({ '_id.teamId': ours })
    await db().collection<{ _id: string }>('agent_token_usage_slot_spans').deleteMany({ _id: ours })
    await closeDb()
  })

  const run = async (query: Partial<UsageQuery>) => {
    const rows = await queryTeamUsage(TEAM, {
      ...day,
      groupBy: [],
      filters: {},
      viewerId: ADMIN,
      ...query,
    })

    return Object.fromEntries(rows.map((row) => [JSON.stringify(row.keys), row.totalTokens]))
  }
  const named = async (
    team: string,
    userId: string,
    teamRole: 'ADMINISTRATOR' | 'EDITOR' | 'VIEWER',
  ) =>
    usageNames(
      team,
      { userId, teamRole },
      ['conversation'],
      await queryTeamUsage(team, {
        ...day,
        groupBy: ['conversation'],
        filters: {},
        viewerId: userId,
      }),
    )

  test('the team is grouped by sender', async () => {
    expect(await run({ groupBy: ['member'] })).toEqual({
      [JSON.stringify({ member: ADMIN })]: 1300,
      [JSON.stringify({ member: MEMBER })]: 120,
    })
  })

  test('a Task counts toward the Bot above it, and a plain chat has no Bot', async () => {
    expect(await run({ groupBy: ['bot'] })).toEqual({
      [JSON.stringify({ bot: BOT })]: 1370,
      [JSON.stringify({ bot: null })]: 50,
    })
    expect(await run({ groupBy: ['conversation'], filters: { model: ['haiku'] } })).toEqual({
      [JSON.stringify({ conversation: TASK })]: 300,
    })
    // What a released Desktop still asks for: the same grouping, under its own key.
    expect(await run({ groupBy: ['task'], filters: { model: ['haiku'] } })).toEqual({
      [JSON.stringify({ task: TASK })]: 300,
    })
  })

  test('buckets carry their start time', async () => {
    expect(await run({ bucket: 'day', groupBy: ['model'] })).toEqual({
      [JSON.stringify({ time: '2026-11-17T00:00:00.000Z', model: 'opus' })]: 1120,
      [JSON.stringify({ time: '2026-11-17T00:00:00.000Z', model: 'haiku' })]: 300,
    })
  })

  test('an administrator sees every conversation’s name', async () => {
    expect(await named(TEAM, ADMIN, 'ADMINISTRATOR')).toEqual({
      conversation: { [BOT]: 'Bot', [TASK]: 'Task', [OWN]: 'Own' },
    })
  })

  test.each(['EDITOR', 'VIEWER'] as const)(
    'a member with %s sees the team’s numbers, but only their own conversations’ names',
    async (teamRole) => {
      expect(await named(TEAM, MEMBER, teamRole)).toEqual({
        conversation: { [BOT]: null, [TASK]: null, [OWN]: 'Own' },
      })
    },
  )

  test('a conversation its owner made private is one merged row to others, and itself to its owner', async () => {
    const team = `${TEAM}-private`
    const secret = `${team}-secret`
    const grouped = async (viewerId: string) =>
      (
        await queryTeamUsage(team, { ...day, groupBy: ['conversation'], filters: {}, viewerId })
      ).map((row) => row.keys)

    await agentConversations().insertOne({
      sessionId: secret,
      teamId: team,
      userId: MEMBER,
      title: 'Salary review',
      generalAccess: 'none',
    } as never)
    await agentTokenUsage().insertMany(
      turn(secret, MEMBER, 'opus', 10).map((row) => ({ ...row, teamId: team })),
    )
    try {
      expect(await grouped(ADMIN)).toEqual([{ conversation: OTHERS_PRIVATE }])
      expect(await grouped(MEMBER)).toEqual([{ conversation: secret }])
      expect(await named(team, MEMBER, 'EDITOR')).toEqual({
        conversation: { [secret]: 'Salary review' },
      })
    } finally {
      await agentTokenUsage().deleteMany({ teamId: team })
      await agentConversations().deleteMany({ teamId: team })
    }
  })

  test('grouped by Bot or by conversation, the same usage adds up the same, private included', async () => {
    const team = `${TEAM}-groupings`
    const bot = `${team}-bot`
    const privateTask = `${team}-private-task`
    const privateChat = `${team}-private-chat`
    const chat = `${team}-chat`
    const totals = async (dimension: 'bot' | 'conversation') =>
      Object.fromEntries(
        (
          await queryTeamUsage(team, { ...day, groupBy: [dimension], filters: {}, viewerId: ADMIN })
        ).map((row) => [String(row.keys[dimension]), row.totalTokens]),
      )

    await agentConversations().insertMany([
      { sessionId: bot, teamId: team, userId: ADMIN, title: 'Bot', avatar: '05-rembrandt' },
      // A teammate's private Task under the admin's Bot, and a private chat in no Bot.
      {
        sessionId: privateTask,
        teamId: team,
        userId: MEMBER,
        title: 'Private task',
        parentSessionId: bot,
        generalAccess: 'none',
      },
      {
        sessionId: privateChat,
        teamId: team,
        userId: MEMBER,
        title: 'Mine',
        generalAccess: 'none',
      },
      { sessionId: chat, teamId: team, userId: ADMIN, title: 'Chat' },
    ] as never)
    await agentTokenUsage().insertMany(
      [
        ...turn(bot, ADMIN, 'opus', 1000),
        ...turn(privateTask, MEMBER, 'opus', 200),
        ...turn(privateChat, MEMBER, 'opus', 30),
        ...turn(chat, ADMIN, 'opus', 4),
      ].map((row) => ({ ...row, teamId: team })),
    )
    try {
      const byBot = await totals('bot')
      const byConversation = await totals('conversation')
      const sum = (rows: Record<string, number>) =>
        Object.values(rows).reduce((total, value) => total + value, 0)

      expect(sum(byBot)).toBe(sum(byConversation))
      // Other members' private usage is the same in both, never a Bot's or "not recorded".
      expect(byBot[OTHERS_PRIVATE]).toBe(230)
      expect(byConversation[OTHERS_PRIVATE]).toBe(230)
      expect(byBot).toEqual({ [bot]: 1000, [OTHERS_PRIVATE]: 230, null: 4 })
    } finally {
      await agentTokenUsage().deleteMany({ teamId: team })
      await agentConversations().deleteMany({ teamId: team })
    }
  })

  test('a group with any model that has no list price has no cost, never a partial one', async () => {
    const team = `${TEAM}-prices`

    await agentTokenUsage().insertMany(
      [
        ...turn(`${team}-a`, ADMIN, 'claude-opus-5-5', 1_000_000),
        // Not in the price table, so it has no list price here.
        ...turn(`${team}-a`, ADMIN, 'gemini-2.5-flash-lite', 1_000_000),
      ].map((row) => ({ ...row, teamId: team })),
    )
    try {
      const [row] = await queryTeamUsage(team, {
        ...day,
        groupBy: ['member'],
        filters: {},
        viewerId: ADMIN,
      })

      expect(row?.totalTokens).toBe(2_000_000)
      expect(row?.costUsd).toBeUndefined()
    } finally {
      await agentTokenUsage().deleteMany({ teamId: team })
    }
  })

  describe('summed slots', () => {
    const SLOT_MS = 15 * 60_000
    // From the first slot that starts in the range to the last that ends in it.
    const slots = (from: Date, to: Date) =>
      [
        new Date(Math.ceil(from.getTime() / SLOT_MS) * SLOT_MS),
        new Date(Math.floor(to.getTime() / SLOT_MS) * SLOT_MS),
      ] as const
    let copies = 0

    const shapes: Partial<UsageQuery>[] = [
      { bucket: 'day', groupBy: ['model'], timeZone: 'Asia/Taipei' },
      // Hours and days that start on the half and the quarter hour.
      { bucket: 'hour', groupBy: ['member'], timeZone: 'Asia/Kolkata' },
      { bucket: 'day', groupBy: ['provider'], timeZone: 'Asia/Kathmandu' },
      { bucket: 'week', groupBy: ['trigger'], timeZone: 'America/New_York' },
      { groupBy: ['runtime', 'computer', 'source', 'outcome'] },
      { bucket: 'day', groupBy: ['conversation'], filters: { computer: ['pc-1'] } },
      { groupBy: ['member'], filters: { model: ['opus', 'flash'], runtime: ['rt-1'] } },
    ]
    // Each shape's rows in one order, costs to the nano-dollar: groups come in any order, and
    // models' costs add up in it.
    const read = (team: string, range: { from: Date; to: Date }) =>
      Promise.all(
        shapes.map(async (shape) =>
          (
            await queryTeamUsage(team, {
              ...range,
              groupBy: [],
              filters: {},
              viewerId: ADMIN,
              ...shape,
            })
          )
            .map((row) => ({ ...row, costUsd: row.costUsd?.toFixed(9) }))
            .sort((a, b) => JSON.stringify(a.keys).localeCompare(JSON.stringify(b.keys))),
        ),
      )

    /** What the range reads from records alone: a copy of the usage no read has summed yet. */
    async function fromRecords(start: Date, range: { from: Date; to: Date }) {
      const copy = `${TEAM}-copy-${String(copies++)}`

      await agentTokenUsage().insertMany(spreadUsage(copy, start))
      const rows = await read(copy, range)

      await sumUsageSlots(copy, ...slots(range.from, range.to))

      return rows
    }

    test('read the same as the records they sum, in any time zone and range, partly summed or not', async () => {
      const team = `${TEAM}-slots`
      const start = new Date('2026-11-10T00:00:00Z')
      // Not on a slot's edge, so its first and last slots are read from records.
      const inner = { from: new Date('2026-11-10T09:07:00Z'), to: new Date('2026-11-11T20:52:00Z') }
      const outer = { from: new Date('2026-11-09T00:00:00Z'), to: new Date('2026-11-13T05:33:00Z') }
      const [innerRecords, outerRecords] = [
        await fromRecords(start, inner),
        await fromRecords(start, outer),
      ]

      await agentTokenUsage().insertMany(spreadUsage(team, start))
      expect(await read(team, inner)).toEqual(innerRecords)
      await sumUsageSlots(team, ...slots(inner.from, inner.to))
      const summed = await usageSlots().countDocuments({ '_id.teamId': team })

      expect(summed).toBeGreaterThan(0)
      // Summed inside, records outside.
      expect(await read(team, inner)).toEqual(innerRecords)
      expect(await read(team, outer)).toEqual(outerRecords)
      await sumUsageSlots(team, ...slots(outer.from, outer.to))
      expect(await usageSlots().countDocuments({ '_id.teamId': team })).toBeGreaterThan(summed)
      expect(await read(team, outer)).toEqual(outerRecords)
      expect(await read(team, inner)).toEqual(innerRecords)
    })

    test('a range inside one slot reads only its own records, summed or not', async () => {
      const team = `${TEAM}-within`
      const record = (time: string, total: number) =>
        turn(`${team}-c`, ADMIN, 'opus', total).map((row) => ({
          ...row,
          teamId: team,
          createdAt: new Date(`2026-11-17T${time}:00Z`),
        }))
      const total = async (from: string, to: string) =>
        (
          await queryTeamUsage(team, {
            from: new Date(`2026-11-17T${from}:00Z`),
            to: new Date(`2026-11-17T${to}:00Z`),
            groupBy: [],
            filters: {},
            viewerId: ADMIN,
          })
        ).reduce((sum, row) => sum + row.totalTokens, 0)

      await agentTokenUsage().insertMany([...record('09:05', 1), ...record('09:12', 10)])
      expect(await total('09:03', '09:10')).toBe(1)
      await sumUsageSlots(team, new Date('2026-11-17T09:00:00Z'), new Date('2026-11-17T10:00:00Z'))
      expect(await total('09:03', '09:10')).toBe(1)
      expect(await total('09:03', '09:13')).toBe(11)
    })

    test('the last hour, not summed yet, is read from records', async () => {
      const team = `${TEAM}-recent`
      const now = Date.now()
      const range = { from: new Date(now - 6 * 3_600_000), to: new Date(now + 60_000) }
      const record = (minutesAgo: number, total: number) =>
        turn(`${team}-c`, ADMIN, 'opus', total).map((row) => ({
          ...row,
          teamId: team,
          createdAt: new Date(now - minutesAgo * 60_000),
        }))
      const total = async () =>
        (
          await queryTeamUsage(team, { ...range, groupBy: [], filters: {}, viewerId: ADMIN })
        ).reduce((sum, row) => sum + row.totalTokens, 0)

      await agentTokenUsage().insertMany([...record(180, 100), ...record(5, 20)])
      expect(await total()).toBe(120)
      await sumUsageSlots(team, ...slots(range.from, new Date(now - 3_600_000)))
      expect(await total()).toBe(120)
      await agentTokenUsage().insertMany(record(1, 3))
      expect(await total()).toBe(123)
      await sumUsageSlots(team, ...slots(range.from, new Date(now - 3_600_000)))
    })
  })
})
