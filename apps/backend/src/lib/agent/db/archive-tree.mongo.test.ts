// A Task never lists without the Task above it: archiving or restoring any part of a
// tree, for everyone or for one member, keeps what a sidebar lists whole.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb } from '@/lib/db'

import { restoreArchivedConversation, setConversationArchived } from './archive'
import { setMemberArchived } from './member-archive'
import { getConversations } from './conversations-list'
import { setupAgentIndexes } from './events'
import { agentConversations } from './shared'

const TEAM = new ObjectId().toHexString()
const OWNER = new ObjectId().toHexString()
const ME = new ObjectId().toHexString()
const actor = { source: 'user' as const, userId: OWNER }
const id = (name: string) => `${TEAM}-${name}`
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000)

const task = (name: string, parent?: string, extra: Record<string, unknown> = {}) => ({
  sessionId: id(name),
  teamId: TEAM,
  userId: OWNER,
  title: name,
  participantIds: [ME],
  lastActiveAt: minutesAgo(1),
  createdAt: minutesAgo(60),
  ...(parent ? { parentSessionId: id(parent) } : {}),
  ...extra,
})

const names = (rows: { sessionId: string }[]) =>
  rows.map((row) => row.sessionId.slice(TEAM.length + 1)).sort((a, b) => a.localeCompare(b))

/** What `viewer`'s sidebar lists, and which of those rows it would list without their parent. */
async function sidebar(viewer: string) {
  const pages = await Promise.all(
    (['mine', 'shared'] as const).map((scope) =>
      getConversations(viewer, { teamId: TEAM, scope, archived: 'exclude', limit: 100 }),
    ),
  )
  const rows = pages.flatMap((page) => page.conversations)
  const listed = new Set(rows.map((row) => row.sessionId))

  return {
    listed: names(rows),
    orphans: names(rows.filter((row) => row.parentSessionId && !listed.has(row.parentSessionId))),
  }
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('a Task tree archives and restores whole', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
  })
  beforeEach(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await agentConversations().insertMany([
      task('root'),
      task('child', 'root'),
      task('sibling', 'root'),
      task('grandchild', 'child'),
    ] as never)
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await closeDb()
  })

  test('a group chat given a parent Bot stays when the Bot is archived, and lists once archived itself (#8187)', async () => {
    await agentConversations().insertMany([
      task('bot', undefined, { avatar: '07-ada' }),
      task('group', 'bot', { kind: 'channel', group: true }),
    ] as never)
    const chats = async (options: { archived?: 'exclude'; sort?: 'archived' }) =>
      names(
        (await getConversations(OWNER, { teamId: TEAM, channels: true, ...options })).conversations,
      )

    await setConversationArchived(id('bot'), true, actor)
    expect(await chats({ archived: 'exclude' })).toEqual(['group'])

    await setConversationArchived(id('group'), true, actor)
    expect(await chats({ sort: 'archived' })).toEqual(['group'])
  })

  test('a turn to an archived grandchild brings back the Tasks above it, not their other threads', async () => {
    await setConversationArchived(id('root'), true, actor)
    expect((await sidebar(OWNER)).listed).toEqual([])

    expect(
      await restoreArchivedConversation(id('grandchild'), { source: 'turn', userId: OWNER }),
    ).toBe(true)
    expect(await sidebar(OWNER)).toEqual({ listed: ['child', 'grandchild', 'root'], orphans: [] })
  })

  test('restoring a grandchild from Archived brings back the Tasks above it', async () => {
    await setConversationArchived(id('root'), true, actor)
    await setConversationArchived(id('grandchild'), false, actor)

    expect(await sidebar(OWNER)).toEqual({ listed: ['child', 'grandchild', 'root'], orphans: [] })
    expect(await sidebar(ME)).toEqual({ listed: ['child', 'grandchild', 'root'], orphans: [] })
  })

  test('a Bot made in a Task comes back alone: it lists on its own', async () => {
    await agentConversations().insertOne(
      task('nested-bot', 'child', { avatar: '05-rembrandt', participantIds: [] }) as never,
    )
    await setConversationArchived(id('root'), true, actor)
    await setConversationArchived(id('nested-bot'), true, actor)
    await setConversationArchived(id('nested-bot'), false, actor)

    expect((await sidebar(OWNER)).listed).toEqual(['nested-bot'])
  })

  test('archiving a shared Task for myself hides the threads below it, for me alone', async () => {
    await setMemberArchived(id('root'), ME, true)

    expect((await sidebar(ME)).listed).toEqual([])
    expect((await sidebar(OWNER)).listed).toEqual(['child', 'grandchild', 'root', 'sibling'])

    await setMemberArchived(id('root'), ME, false)
    expect(await sidebar(ME)).toEqual({
      listed: ['child', 'grandchild', 'root', 'sibling'],
      orphans: [],
    })
  })

  test('a thread I archived on its own stays archived when I restore the Task above it', async () => {
    await setMemberArchived(id('grandchild'), ME, true)
    await Bun.sleep(5)
    await setMemberArchived(id('root'), ME, true)
    await setMemberArchived(id('root'), ME, false)

    expect(await sidebar(ME)).toEqual({ listed: ['child', 'root', 'sibling'], orphans: [] })
  })

  test('restoring a thread for myself brings back the Tasks above it for me', async () => {
    await setMemberArchived(id('root'), ME, true)
    await setMemberArchived(id('grandchild'), ME, false)

    expect(await sidebar(ME)).toEqual({ listed: ['child', 'grandchild', 'root'], orphans: [] })
  })
})

describe.skipIf(!process.env.TEST_MONGODB_URI)('parents a member cannot read', () => {
  beforeAll(async () => {
    await connectDb()
    await setupAgentIndexes()
    await agentConversations().deleteMany({ teamId: TEAM })
    await agentConversations().insertMany([
      // A Bot is its owner's alone, whoever its Tasks are shared with.
      task('bot', undefined, { avatar: '05-rembrandt', participantIds: [] }),
      task('bot-task', 'bot'),
      task('bot-subtask', 'bot-task'),
      task('root'),
      task('private', 'root', { generalAccess: 'none', participantIds: [] }),
      task('shared-below-private', 'private'),
    ] as never)
  })
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId: TEAM })
    await closeDb()
  })

  test('a listing never returns a parent the viewer cannot read, nor anything above it', async () => {
    const { conversations, parents } = await getConversations(ME, {
      teamId: TEAM,
      scope: 'shared',
      archived: 'exclude',
      limit: 1,
      withParents: true,
    })
    const more = await getConversations(ME, {
      teamId: TEAM,
      scope: 'shared',
      archived: 'exclude',
      withParents: true,
    })

    expect(conversations).toHaveLength(1)
    expect(names([...parents, ...more.parents])).not.toContain('bot')
    expect(names([...parents, ...more.parents])).not.toContain('private')
    expect(names(more.conversations)).toEqual([
      'bot-subtask',
      'bot-task',
      'root',
      'shared-below-private',
    ])
  })
})
