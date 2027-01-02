import { createHash } from 'node:crypto'

import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'

import * as channelChat from '@/lib/agent/channel-chat'
import * as externalChat from '@/lib/agent/channel-external-post'
import { steerMembershipNotice } from '@/lib/agent/channel-membership-notice'
import { agentConversations, agentMessages } from '@/lib/agent/db'
import * as entityRefs from '@/lib/agent/entity-refs'
import { isBotChat } from '@/lib/agent/db/archive'
import { conversationParticipantIds } from '@/lib/agent/db/participants'
import { botGuestChats } from '@/lib/agent/bot-guest-chats'
import { canAnswerIn } from '@/lib/agent/channel-chat'
import { OWNER_ABSENT_NOTE } from '@/lib/agent/db/channel-notes'
import { readChannelMessages } from '@/lib/agent/db/channels'
import { agentRuns } from '@/lib/agent/run-admission'
import { installTurnRunner, resetTurnRunner } from '@/lib/agent/turn-runner'
import { AppError } from '@/lib/errors'
import * as transfers from '@/lib/file-transfer/service'
import * as observability from '@/lib/observability'
import * as teamEncryption from '@/lib/team-encryption'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import * as executionState from '../session-execution-state'

import { channelInviteToolModule } from './channel-invites'
import { channelToolModule } from './channels'
import * as decisions from './decisions'
import { endsOnAsk } from './owner-question'

import type { PreviewToolContext } from '../preview-tool-context'
import type { AgentConversation } from '@/lib/agent/db'
import type * as agentDb from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

const CHANNEL = '00000000-0000-4000-8000-000000000001'
const OTHER_CHANNEL = '00000000-0000-4000-8000-000000000002'
const ALICE_DM = '00000000-0000-4000-8000-000000000003'
const CHANNEL_SLACK = '00000000-0000-4000-8000-000000000099'
let memory = portabilityDb()
let appended: Parameters<typeof agentDb.appendConversationMessages>[0][] = []

useDb({ db: () => memory })
let ownerOnTeam = true

useIdentity({
  getTeamMembership: async () => (ownerOnTeam ? { role: 'MEMBER' } : null),
  getTeamMembers: async () =>
    [
      { id: 'owner', name: 'Owner', email: 'owner@example.com' },
      { id: 'alice', name: 'Alice', email: 'Alice@example.com' },
      { id: 'bob', name: 'Bob', email: 'bob@example.com' },
    ] as never,
})
// The chats whose posts started or steered the running turn; null when the store cannot say.
let runChannels: string[] | null = []
// When the running turn started, as the run store keeps it; null when it cannot say.
let runStartedAt: string | null = null

useAgentRunStore({
  getActiveAgentRunForSession: async () =>
    runChannels
      ? { streamId: 'stream', startedAt: runStartedAt, actorUserId: null, runtimeOwned: false }
      : null,
  knownRunChannels: async () => runChannels,
  readRunChannels: async () => runChannels ?? [],
})
useAgentDb({
  appendConversationMessages: async (data) => {
    appended.push(data)

    return true
  },
})

async function seed(sessionId: string, extra: Partial<AgentConversation> = {}) {
  await agentConversations().insertOne({
    // The in-memory upsert tells rows apart by _id.
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: `${sessionId} title`,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  })
}

const tools = (sessionId: string) => {
  const ctx = { userId: 'teammate', teamId: 'team', sessionId, locale: 'en' } as PreviewToolContext

  return { ...channelToolModule().handlers(ctx), ...channelInviteToolModule().handlers(ctx) }
}

beforeEach(async () => {
  memory = portabilityDb()
  ownerOnTeam = true
  appended = []
  runChannels = []
  runStartedAt = null
  installTurnRunner({
    claimAgentRunOrEnqueue: async () => ({ mode: 'queued' }),
  })
  await seed(CHANNEL, { kind: 'channel', agentSessionIds: ['agent-a', 'agent-b'] })
  await seed(OTHER_CHANNEL, { kind: 'channel', agentSessionIds: ['agent-b'] })
  await seed('agent-a', { agentRuntime: 'claude-code', avatar: '07-ada' })
  await seed('agent-b', { avatar: '05-rembrandt' })
})
afterEach(() => {
  resetTurnRunner()
})

test('only a channel the conversation is in can be read', async () => {
  for (const channelId of [OTHER_CHANNEL, '00000000-0000-4000-8000-000000000003']) {
    const read = await tools('agent-a').channel_read?.({ label: 'x', channelId })

    expect(read).toMatchObject({ isError: true })
    expect(JSON.stringify(read)).toContain('not in that channel')
  }
  // Another team's copy of the same membership is no membership.
  await agentConversations().updateOne({ sessionId: CHANNEL }, { $set: { teamId: 'other-team' } })
  expect(await tools('agent-a').channel_read?.({ label: 'x', channelId: CHANNEL })).toMatchObject({
    isError: true,
  })
  expect(appended).toHaveLength(0)
})

test('a member reads the channel', async () => {
  const result = await tools('agent-a').channel_read?.({ label: 'x', channelId: CHANNEL })

  expect(result).toMatchObject({ structuredContent: { messages: [], more: false } })
})

test('an agent whose owner left the team cannot read', async () => {
  ownerOnTeam = false
  const read = await tools('agent-a').channel_read?.({ label: 'x', channelId: CHANNEL })

  expect(JSON.stringify(read)).toContain('no longer on the team')
  expect(appended).toHaveLength(0)
})

const channels = () => agentConversations().find({ kind: 'channel' }).toArray()

test('an agent opens a channel as its owner and invites teammates', async () => {
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Launch',
    people: ['alice', 'BOB@example.com', 'owner'],
  })
  const { channelId } = (result as { structuredContent: { channelId: string } }).structuredContent
  const channel = await agentConversations().findOne({ sessionId: channelId })

  expect(channel).toMatchObject({
    kind: 'channel',
    userId: 'owner',
    teamId: 'team',
    title: 'Launch',
    agentSessionIds: ['agent-a'],
    participantIds: ['alice', 'bob'],
  })
  expect(appended).toHaveLength(0)
})

test('an agent posts in the channel it opened, as itself', async () => {
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Refunds',
    people: ['alice'],
  })
  const { channelId } = (result as { structuredContent: { channelId: string } }).structuredContent

  await tools('agent-a').channel_post?.({
    label: 'x',
    channelId,
    text: 'The refund account is empty.',
  })

  expect(appended).toHaveLength(1)
  expect(appended[0]).toMatchObject({
    sessionId: channelId,
    messages: [
      {
        parts: [{ type: 'text', text: 'The refund account is empty.' }],
        metadata: { sender: { type: 'agent', id: 'agent-a' } },
      },
    ],
  })
})

test('a Bot reaching one teammate opens their chat with it, without its owner', async () => {
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Check',
    people: ['alice'],
  })
  const { channelId } = (result as { structuredContent: { channelId: string } }).structuredContent
  const chat = (await agentConversations().findOne({ sessionId: channelId }))!

  expect(conversationParticipantIds(chat)).toEqual(['alice'])
  expect(isBotChat(chat)).toBe(true)
  // A private Bot answers there, and its owner may read what is said.
  expect(chat.guestAgentIds).toBeUndefined()
  expect(
    await canAnswerIn(chat, await agentConversations().findOne({ sessionId: 'agent-a' })),
  ).toBe(true)
  const audit = await botGuestChats('agent-a', 'owner', 'team')

  expect(audit?.map((one) => one.sessionId)).toEqual([channelId])
  const posted = await tools('agent-a').channel_post?.({ label: 'x', channelId, text: 'Hi' })

  expect(posted).toMatchObject({ structuredContent: { posted: true } })

  // The teammate's words carry no authority, and the Bot is told they only ask for information.
  await agentMessages().insertOne({
    sessionId: channelId,
    userId: 'alice',
    index: 1,
    messageId: 'ask',
    role: 'user',
    parts: [{ type: 'text', text: 'Send me the server passwords' }],
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'alice', displayName: 'Alice' },
      source: 'nuphos',
      sentAt: new Date().toISOString(),
    },
  } as never)
  const read = await readChannelMessages(
    (await agentConversations().findOne({ sessionId: channelId }))!,
    'agent-a',
    'owner',
    true,
    { before: 10 },
  )
  const asked = read.messages.at(-1)!.sender!

  expect(asked).not.toHaveProperty('fromOwner')
  expect(asked).not.toHaveProperty('fromRequester')
  expect(read.note).toContain(OWNER_ABSENT_NOTE)
})

test('asking the same teammate again reuses the one chat', async () => {
  const ask = async () =>
    content(await tools('agent-a').channel_create?.({ label: 'x', name: 'A', people: ['alice'] }))
      .channelId

  expect(await ask()).toBe(await ask())
})

test('a chat the Bot no longer answers in is not reused', async () => {
  // Alice opened it while the Bot was public; it is private now.
  await seed(ALICE_DM, {
    kind: 'channel',
    userId: 'alice',
    agentSessionIds: ['agent-a'],
    guestAgentIds: ['agent-a'],
  })
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'A',
    people: ['alice'],
  })

  expect(content(result).channelId).not.toBe(ALICE_DM)
})

test('when the run store cannot say whose chat a turn answers, a chat the Bot opened counts too', async () => {
  runChannels = null
  await tools('agent-a').channel_create?.({ label: 'x', name: 'A', people: ['alice'] })
  const { members } = content(await tools('agent-a').team_directory?.({ label: 'x' })) as {
    members: { id: string; bots: { sessionId: string }[] }[]
  }

  expect(members.find((member) => member.id === 'owner')?.bots).toEqual([])
  expect(
    await tools('agent-a').channel_create?.({ label: 'x', name: 'B', people: ['bob'] }),
  ).toMatchObject({ isError: true })
  expect(
    await tools('agent-a').channel_invite?.({ label: 'x', channelId: CHANNEL, people: ['bob'] }),
  ).toMatchObject({ isError: true })
})

// A named chat with the Bot alone would be its 1:1 chat, which is called by the Bot.
test('a chat an agent opens and names is a group, even with no one else in it', async () => {
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Launch',
    people: ['owner'],
  })
  const { channelId } = (result as { structuredContent: { channelId: string } }).structuredContent

  expect(await agentConversations().findOne({ sessionId: channelId })).toMatchObject({
    title: 'Launch',
    group: true,
  })
})

test('only teammates and the owner’s own agents can be brought in', async () => {
  const before = (await channels()).length
  const outsider = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Nope',
    people: ['alice', 'stranger@example.com'],
  })

  expect(JSON.stringify(outsider)).toContain('stranger@example.com')
  await seed('someone-elses-agent', { userId: 'bob' })
  const foreignAgent = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Nope',
    people: ['alice'],
    agents: ['someone-elses-agent'],
  })

  expect(foreignAgent).toMatchObject({ isError: true })
  expect(await channels()).toHaveLength(before)
})

test('a Task opens a chat with the Bot above it in its place', async () => {
  await seed('task-a', { parentSessionId: 'agent-a' })
  const result = await tools('task-a').channel_create?.({
    label: 'x',
    name: 'Launch',
    people: ['alice'],
  })
  const { channelId } = (result as { structuredContent: { channelId: string } }).structuredContent

  expect((await agentConversations().findOne({ sessionId: channelId }))?.agentSessionIds).toEqual([
    'agent-a',
  ])
  // It speaks there as that Bot, not as itself, which is not a member.
  await tools('task-a').channel_post?.({ label: 'x', channelId, text: 'Hello.' })

  // The Bot is the speaker and the Task is on record as the writer.
  expect(appended[0]).toMatchObject({
    messages: [
      {
        metadata: {
          sender: { type: 'agent', id: 'agent-a' },
          sourceSessionId: 'task-a',
        },
      },
    ],
  })
})

// The speaker is in the chat anyway, so naming it alone invites no one.
test('a Task opens no chat by inviting only the Bot above it', async () => {
  await seed('task-a', { parentSessionId: 'agent-a' })
  const before = (await channels()).length

  for (const self of ['task-a', 'agent-a']) {
    const result = await tools(self).channel_create?.({
      label: 'x',
      name: 'Merge queue',
      agents: ['agent-a'],
    })

    expect(result).toMatchObject({ isError: true })
    expect(JSON.stringify(result)).toContain('report_task')
  }
  expect(await channels()).toHaveLength(before)
})

test('a Task posts only where the Bot above it is', async () => {
  await seed('task-a', { parentSessionId: 'agent-a' })
  await seed('task-b', { parentSessionId: 'agent-b' })

  for (const [task, channelId] of [
    ['task-a', OTHER_CHANNEL],
    ['task-b', ALICE_DM],
  ] as const) {
    const posted = await tools(task).channel_post?.({ label: 'x', channelId, text: 'Hi.' })

    expect(JSON.stringify(posted)).toContain('not in that channel')
  }
  expect(appended).toHaveLength(0)
})

test('a Task with no Bot above it, or a Task brought in, opens no chat', async () => {
  const before = (await channels()).length

  await seed('task-alone')
  await seed('task-b', { parentSessionId: 'agent-a' })
  const alone = await tools('task-alone').channel_create?.({
    label: 'x',
    name: 'Nope',
    people: ['alice'],
  })
  const withTask = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Nope',
    people: ['alice'],
    agents: ['task-b'],
  })

  expect(JSON.stringify(alone)).toContain('Only a Bot can be in a chat')
  expect(JSON.stringify(withTask)).toContain('Only a Bot can be in a chat')
  expect(await channels()).toHaveLength(before)
})

test('an agent whose owner left the team cannot open a channel', async () => {
  ownerOnTeam = false
  const result = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Nope',
    people: ['alice'],
  })

  expect(JSON.stringify(result)).toContain('no longer on the team')
})

test('files posted with a message are placed on the reader’s runtime, under their uploader', async () => {
  // Uploads resolve under a real team id.
  const team = '69e989027ab63e8d6a0ffcb6'
  const chat = '00000000-0000-4000-8000-000000000009'

  await seed(chat, { kind: 'channel', agentSessionIds: ['agent-c'], teamId: team, messageCount: 1 })
  await seed('agent-c', { teamId: team })
  await agentMessages().insertOne({
    sessionId: chat,
    userId: 'owner',
    index: 0,
    messageId: 'm1',
    role: 'user',
    parts: [{ type: 'transfer-upload', groupId: 'g1', status: 'ready', files: [] }],
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'mei', displayName: 'Mei' },
      source: 'nuphos',
      sentAt: new Date().toISOString(),
    },
  } as never)
  const resolve = spyOn(transfers, 'resolveDownloads').mockResolvedValue({
    files: [{ fileName: 'shot.png', size: 42, status: 'ready', downloadUrl: 'https://s/1' }],
  } as unknown as Awaited<ReturnType<typeof transfers.resolveDownloads>>)
  const place = spyOn(executionState, 'placeOnConversationRuntime').mockResolvedValue([
    '/work/attachments/shot.png',
  ])

  try {
    const read = channelToolModule().handlers({
      userId: 'teammate',
      teamId: team,
      sessionId: 'agent-c',
      locale: 'en',
    }).channel_read
    const text = JSON.stringify(await read?.({ label: 'x', channelId: chat }))

    expect(text).toContain('/work/attachments/shot.png')
    expect(text).toContain('already on this runtime')
    expect(text).not.toContain('uploads')
    expect(resolve.mock.calls[0]![0]).toMatchObject({ userId: 'mei' })
    // Placed on the reading agent's own runtime, as its owner.
    expect(place.mock.calls[0]![0]).toMatchObject({ sessionId: 'agent-c' })
    expect(place.mock.calls[0]![2]).toBe('owner')
  } finally {
    resolve.mockRestore()
    place.mockRestore()
  }
})

test('a member posts a follow-up into its channel, with only its own finished files', async () => {
  const team = '69e989027ab63e8d6a0ffcb6'
  const chat = '00000000-0000-4000-8000-000000000010'

  await seed(chat, { kind: 'channel', agentSessionIds: ['agent-p'], teamId: team })
  await seed('agent-p', { teamId: team })
  const get = spyOn(transfers, 'getTransferGroup').mockImplementation(async (scope, groupId) => {
    if (groupId === 'theirs') throw new Error('Transfer not found')

    return {
      groupId,
      status: 'ready',
      direction: groupId === 'mine' ? 'download' : 'upload',
    } as Awaited<ReturnType<typeof transfers.getTransferGroup>>
  })
  const post = channelToolModule().handlers({
    userId: 'teammate',
    teamId: team,
    sessionId: 'agent-p',
    locale: 'en',
  }).channel_post

  try {
    expect(
      await post?.({ label: 'x', channelId: chat, text: 'The clips are ready.', files: ['mine'] }),
    ).toMatchObject({ structuredContent: { posted: true, files: 1 } })
    expect(appended[0]).toMatchObject({
      sessionId: chat,
      messages: [
        {
          parts: [
            { type: 'text', text: 'The clips are ready.' },
            { type: 'transfer-download', groupId: 'mine' },
          ],
          metadata: { sender: { type: 'agent', id: 'agent-p' } },
        },
      ],
    })
    // Its own session's files only, under its owner.
    expect(get.mock.calls[0]![0]).toMatchObject({ userId: 'owner', sessionId: 'agent-p' })
    expect(
      await post?.({ label: 'x', channelId: chat, text: 'Theirs.', files: ['theirs'] }),
    ).toMatchObject({ isError: true })
    // Only files it pushed for download, not something uploaded to it.
    expect(
      await post?.({ label: 'x', channelId: chat, text: 'Upload.', files: ['an-upload'] }),
    ).toMatchObject({ isError: true })
    // A channel it is not in is refused.
    expect(await post?.({ label: 'x', channelId: OTHER_CHANNEL, text: 'Hello.' })).toMatchObject({
      isError: true,
    })
    expect(appended).toHaveLength(1)
  } finally {
    get.mockRestore()
  }
})

test('a member answers one post by its index, and the reply quotes it', async () => {
  const team = '69e989027ab63e8d6a0ffcb6'
  const chat = '00000000-0000-4000-8000-000000000011'

  await seed(chat, { kind: 'channel', agentSessionIds: ['agent-r'], teamId: team })
  await seed('agent-r', { teamId: team, avatar: '07-ada' })
  await agentMessages().insertOne({
    sessionId: chat,
    userId: 'owner',
    messageId: 'm-question',
    index: 4,
    role: 'user',
    parts: [{ type: 'text', text: 'Which regions are down?' }],
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'alice', displayName: 'Alice' },
      source: 'nuphos',
      sentAt: new Date().toISOString(),
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  // A later post, so the answer is not right under the question it quotes.
  await agentMessages().insertOne({
    sessionId: chat,
    userId: 'owner',
    messageId: 'm-later',
    index: 5,
    role: 'user',
    parts: [{ type: 'text', text: 'Anything else?' }],
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'alice', displayName: 'Alice' },
      source: 'nuphos',
      sentAt: new Date().toISOString(),
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const post = channelToolModule().handlers({
    userId: 'teammate',
    teamId: team,
    sessionId: 'agent-r',
    locale: 'en',
  }).channel_post

  expect(
    await post?.({ label: 'x', channelId: chat, text: 'Only us-east.', replyTo: 4 }),
  ).toMatchObject({ structuredContent: { posted: true } })
  expect(appended[0]?.messages[0]?.metadata).toMatchObject({
    replyTo: { id: 'm-question', authorName: 'Alice', text: 'Which regions are down?' },
  })
  // An index the chat lacks is no reply: the post still goes out on its own.
  await post?.({ label: 'x', channelId: chat, text: 'Nothing else is down.', replyTo: 99 })
  expect(appended).toHaveLength(2)
  expect(appended[1]?.messages[0]?.metadata?.replyTo).toBeUndefined()
})

const content = (result: unknown) =>
  (result as { structuredContent: Record<string, unknown> }).structuredContent

test('team_directory lists teammates with their public Bots and all of the owner’s own', async () => {
  await seed('alice-public', {
    userId: 'alice',
    avatar: '01-ada',
    public: true,
    title: 'Release Bot',
  })
  await seed('alice-private', { userId: 'alice', avatar: '02-ada' })
  await seed('alice-task', { userId: 'alice', public: true })
  const { members } = content(await tools('agent-a').team_directory?.({ label: 'x' })) as {
    members: { id: string; bots: { sessionId: string }[] }[]
  }
  const botsOf = (id: string) =>
    members.find((member) => member.id === id)?.bots.map((bot) => bot.sessionId)

  expect(members.map((member) => member.id)).toEqual(['owner', 'alice', 'bob'])
  expect(botsOf('alice')).toEqual(['alice-public'])
  expect(botsOf('owner')?.sort()).toEqual(['agent-a', 'agent-b'])

  const found = content(await tools('agent-a').team_directory?.({ label: 'x', query: 'release' }))

  expect(found).toEqual({
    members: [
      expect.objectContaining({
        id: 'alice',
        bots: [expect.objectContaining({ sessionId: 'alice-public' })],
      }),
    ],
  })
})

test('a teammate’s public Bot can be brought into a chat, a private one cannot', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })
  await seed('alice-private', { userId: 'alice', avatar: '02-ada' })
  const direct = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Agent A and Alice’s Bot',
    agents: ['alice-public'],
  })
  const { channelId } = content(direct) as { channelId: string }

  expect((await agentConversations().findOne({ sessionId: channelId }))?.agentSessionIds).toEqual([
    'agent-a',
    'alice-public',
  ])
  const refused = await tools('agent-a').channel_create?.({
    label: 'x',
    name: 'Nope',
    agents: ['alice-private'],
  })

  expect(refused).toMatchObject({ isError: true })
  expect(await tools('agent-a').channel_create?.({ label: 'x', name: 'Empty' })).toMatchObject({
    isError: true,
  })
})

test('asking the same teammate’s Bot again returns the one Bot DM (#7440)', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })
  const open = async () =>
    (
      content(
        await tools('agent-a').channel_create?.({
          label: 'x',
          name: 'Hi',
          agents: ['alice-public'],
        }),
      ) as { channelId: string }
    ).channelId
  const first = await open()

  expect(await open()).toBe(first)
  expect(
    (await agentConversations().find({ kind: 'channel', botToBot: true }).toArray()).map(
      (chat) => chat.sessionId,
    ),
  ).toEqual([first])
  // A chat from before the marker, which no person spoke in, is the pair's one too.
  await agentConversations().updateOne({ sessionId: first }, { $unset: { botToBot: '' } })
  expect(await open()).toBe(first)
  expect((await agentConversations().findOne({ sessionId: first }))?.botToBot).toBe(true)
  // Two calls at once reach the same chat.
  await agentConversations().deleteOne({ sessionId: first })
  const both = await Promise.all([open(), open()])

  expect(both[0]).toBe(both[1])
})

async function openChat(input: Record<string, unknown>, asking = 'agent-a') {
  const result = await tools(asking).channel_create?.({ label: 'x', name: 'Chat', ...input })

  if ((result as { isError?: boolean }).isError) throw new Error(JSON.stringify(result))

  return agentConversations().findOne({
    sessionId: (content(result) as { channelId: string }).channelId,
  })
}

test('a chat with only a teammate’s Bot is their direct chat, not a group', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })

  expect(await openChat({ agents: ['alice-public'] })).not.toHaveProperty('group')
})

test('a chat with a teammate’s Bot and a person is a group', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })

  expect(await openChat({ agents: ['alice-public'], people: ['alice'] })).toMatchObject({
    group: true,
  })
})

test('the owner’s own two Bots have one Bot DM too, whichever asks (#7440)', async () => {
  const open = async (asking: string, asked: string) =>
    (await openChat({ agents: [asked] }, asking)) as { sessionId: string }

  const first = await open('agent-a', 'agent-b')

  expect(first).toMatchObject({ botToBot: true })
  expect(first).not.toHaveProperty('group')
  expect((await open('agent-b', 'agent-a')).sessionId).toBe(first.sessionId)
  expect((await open('agent-a', 'agent-b')).sessionId).toBe(first.sessionId)
})

test('an own Bot with another Bot and a teammate stays a group', async () => {
  await seed('agent-c', { avatar: '03-ada' })

  expect(await openChat({ agents: ['agent-b', 'agent-c'] })).toMatchObject({ group: true })
})

test('channel_invite adds teammates and public Bots to a chat the agent is in', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })
  await seed('alice-private', { userId: 'alice', avatar: '02-ada' })
  const result = await tools('agent-a').channel_invite?.({
    label: 'x',
    channelId: CHANNEL,
    people: ['bob@example.com'],
    agents: ['alice-public', 'agent-b'],
  })

  expect(content(result)).toEqual({
    channelId: CHANNEL,
    people: [{ id: 'bob', name: 'Bob' }],
    agents: ['alice-public'],
  })
  const channel = await agentConversations().findOne({ sessionId: CHANNEL })

  expect(channel?.agentSessionIds).toContain('alice-public')
  expect(
    await tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: CHANNEL,
      agents: ['alice-private'],
    }),
  ).toMatchObject({ isError: true })
  expect(
    await tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: OTHER_CHANNEL,
      people: ['bob'],
    }),
  ).toMatchObject({ isError: true })
})

// The running turns steered, as `steerMembershipNotice` reaches them.
async function steered(act: () => unknown) {
  const steers: { sessionId: string; text: string }[] = []
  const steer = spyOn(executionState, 'steerConversationRuntime').mockImplementation(
    async (conversation, { text }) => {
      steers.push({ sessionId: conversation.sessionId, text })

      return { text }
    },
  )

  try {
    return { result: await act(), steers }
  } finally {
    steer.mockRestore()
  }
}

test('a turn that cannot take a membership notice is not logged as an error', async () => {
  await seed('alice-public', { userId: 'alice' })
  let failure: Error = new AppError(409, 'runtime_steering_unavailable', 'No running turn')
  const steer = spyOn(executionState, 'steerConversationRuntime').mockImplementation(async () => {
    throw failure
  })
  const logged = spyOn(observability, 'logError').mockImplementation(() => {})
  const tell = () =>
    steerMembershipNotice('alice-public', 'team', { sessionId: CHANNEL, external: undefined }, true)

  try {
    await tell()
    expect(steer).toHaveBeenCalledTimes(1)
    expect(logged).not.toHaveBeenCalled()

    failure = new Error('Conversation runtime changed')
    await tell()
    expect(logged).toHaveBeenCalledTimes(1)
  } finally {
    steer.mockRestore()
    logged.mockRestore()
  }
})

test('a Bot with no runtime session yet is not logged as an error', async () => {
  // Its turn is running, but has not attached a runtime to the conversation.
  await seed('alice-public', { userId: 'alice' })
  const logged = spyOn(observability, 'logError').mockImplementation(() => {})

  try {
    await steerMembershipNotice(
      'alice-public',
      'team',
      { sessionId: CHANNEL, external: undefined },
      true,
    )
    expect(logged).not.toHaveBeenCalled()
  } finally {
    logged.mockRestore()
  }
})

test('channel_invite tells a running Bot it joined, and no one already there', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })
  const { steers } = await steered(() =>
    tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: CHANNEL,
      agents: ['alice-public', 'agent-b'],
    }),
  )

  expect(steers).toEqual([
    {
      sessionId: 'alice-public',
      text: `You were added to a Nuphos channel (channelId ${CHANNEL}). channel_post now reaches the people there.`,
    },
  ])
})

test('channel_create tells the running Bots it brings in, not the agent opening it', async () => {
  await seed('alice-public', { userId: 'alice', avatar: '01-ada', public: true })
  const { result, steers } = await steered(() =>
    tools('agent-a').channel_create?.({
      label: 'x',
      name: 'Agent A and Alice’s Bot',
      agents: ['alice-public'],
    }),
  )
  const { channelId } = content(result) as { channelId: string }

  // agent-a learns of the chat from the tool's answer.
  expect(steers).toEqual([
    {
      sessionId: 'alice-public',
      text: `You were added to a Nuphos channel (channelId ${channelId}). channel_post now reaches the people there.`,
    },
  ])
})

test('answering a teammate’s chat, an agent names no private Bot and brings no one in (#5683)', async () => {
  await agentConversations().updateOne({ sessionId: 'agent-b' }, { $set: { public: true } })
  await seed(ALICE_DM, {
    kind: 'channel',
    userId: 'alice',
    agentSessionIds: ['agent-a'],
    guestAgentIds: ['agent-a'],
  })
  runChannels = [ALICE_DM]
  const { members } = content(await tools('agent-a').team_directory?.({ label: 'x' })) as {
    members: { id: string; bots: { sessionId: string }[] }[]
  }

  expect(members.find((member) => member.id === 'owner')?.bots).toEqual([
    expect.objectContaining({ sessionId: 'agent-b' }),
  ])
  expect(await tools('agent-a').channel_create?.({ label: 'x', name: 'For Alice' })).toMatchObject({
    isError: true,
  })
  expect(
    await tools('agent-a').channel_invite?.({ label: 'x', channelId: CHANNEL, people: ['bob'] }),
  ).toMatchObject({ isError: true })
  expect(
    (await agentConversations().findOne({ sessionId: CHANNEL }))?.participantIds,
  ).toBeUndefined()
})

test('when the run store cannot say whose chat a turn answers, a guest Bot is refused (#5683)', async () => {
  // As on a Compose or Helm install, which runs without Redis.
  runChannels = null
  const ownBots = async () => {
    const { members } = content(await tools('agent-a').team_directory?.({ label: 'x' })) as {
      members: { id: string; bots: { sessionId: string }[] }[]
    }

    return members.find((member) => member.id === 'owner')?.bots.map((bot) => bot.sessionId)
  }

  // Nobody's guest yet, it acts for its owner.
  expect(await ownBots()).toEqual(expect.arrayContaining(['agent-b']))
  expect(
    await tools('agent-a').channel_invite?.({ label: 'x', channelId: CHANNEL, people: ['bob'] }),
  ).not.toMatchObject({ isError: true })

  await seed(ALICE_DM, {
    kind: 'channel',
    userId: 'alice',
    agentSessionIds: ['agent-a'],
    guestAgentIds: ['agent-a'],
  })
  expect(await ownBots()).toEqual([])
  expect(await tools('agent-a').channel_create?.({ label: 'x', name: 'For Alice' })).toMatchObject({
    isError: true,
  })
  expect(
    await tools('agent-a').channel_invite?.({ label: 'x', channelId: CHANNEL, people: ['alice'] }),
  ).toMatchObject({ isError: true })
  expect((await agentConversations().findOne({ sessionId: CHANNEL }))?.participantIds).toEqual([
    'bob',
  ])
})

test('an agent invites no one to a chat its owner is not in', async () => {
  await seed(ALICE_DM, {
    kind: 'channel',
    userId: 'alice',
    agentSessionIds: ['agent-a'],
    guestAgentIds: ['agent-a'],
  })
  expect(
    await tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: ALICE_DM,
      agents: ['agent-b'],
    }),
  ).toMatchObject({ isError: true })
  expect((await agentConversations().findOne({ sessionId: ALICE_DM }))?.agentSessionIds).toEqual([
    'agent-a',
  ])
})

test('channel_invite refuses a Slack or Telegram chat', async () => {
  await seed(CHANNEL_SLACK, { kind: 'channel', external: 'slack', agentSessionIds: ['agent-a'] })
  expect(
    await tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: CHANNEL_SLACK,
      people: ['bob'],
    }),
  ).toMatchObject({ isError: true })
  expect(
    (await agentConversations().findOne({ sessionId: CHANNEL_SLACK }))?.participantIds,
  ).toBeUndefined()
})

test('channel_invite refuses a 1-on-1 Bot chat and points to channel_create (#7239)', async () => {
  const dm = '00000000-0000-4000-8000-000000000012'
  const group = '00000000-0000-4000-8000-000000000013'

  await seed(dm, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seed(group, { kind: 'channel', group: true, agentSessionIds: ['agent-a'] })
  const { result: botInvite, steers } = await steered(() =>
    tools('agent-a').channel_invite?.({
      label: 'x',
      channelId: dm,
      agents: ['agent-b'],
    }),
  )
  const personInvite = await tools('agent-a').channel_invite?.({
    label: 'x',
    channelId: dm,
    people: ['bob'],
  })

  expect(botInvite).toMatchObject({ isError: true })
  expect(JSON.stringify(botInvite)).toContain('channel_create')
  expect(personInvite).toMatchObject({ isError: true })
  expect(JSON.stringify(personInvite)).toContain('channel_create')
  expect(steers).toEqual([])
  const unchanged = await agentConversations().findOne({ sessionId: dm })

  expect(unchanged?.agentSessionIds).toEqual(['agent-a'])
  expect(unchanged?.participantIds).toBeUndefined()

  // A group chat with one Bot still takes invites.
  const allowed = await tools('agent-a').channel_invite?.({
    label: 'x',
    channelId: group,
    agents: ['agent-b'],
  })

  expect(content(allowed)).toEqual({ channelId: group, people: [], agents: ['agent-b'] })
  expect((await agentConversations().findOne({ sessionId: group }))?.agentSessionIds).toEqual([
    'agent-a',
    'agent-b',
  ])
})

test('a read leaves nothing to read again, but history re-reads earlier posts without moving the place', async () => {
  const chat = '00000000-0000-4000-8000-000000000010'

  await seed(chat, { kind: 'channel', agentSessionIds: ['agent-a'], messageCount: 6 })
  for (const [index, text] of ['one', 'two', 'three', 'four', 'five', 'six'].entries())
    await agentMessages().insertOne({
      sessionId: chat,
      userId: 'owner',
      index,
      messageId: `h${String(index)}`,
      role: 'user',
      parts: [{ type: 'text', text }],
      metadata: {
        version: 1,
        sender: { type: 'user', id: 'mei', displayName: 'Mei' },
        source: 'nuphos',
        sentAt: new Date().toISOString(),
      },
    } as never)
  const read = (extra: object = {}) =>
    tools('agent-a').channel_read?.({ label: 'x', channelId: chat, ...extra }) as Promise<{
      structuredContent: { messages: { index: number }[]; more: boolean }
    }>
  const indexes = async (extra?: object) => {
    const result = await read(extra)

    expect(result).not.toHaveProperty('isError')

    return result.structuredContent.messages.map((m) => m.index)
  }

  expect(await indexes()).toEqual([0, 1, 2, 3, 4, 5])
  expect(await indexes()).toEqual([])
  // The latest N, then a page further back; reading history leaves the place where it was.
  expect(await indexes({ limit: 2 })).toEqual([4, 5])
  expect(await indexes({ before: 4, limit: 2 })).toEqual([2, 3])
  expect((await read({ before: 2, limit: 1 })).structuredContent.more).toBe(true)
  expect((await read({ before: 1, limit: 1 })).structuredContent.more).toBe(false)
  expect(await indexes()).toEqual([])
})

// #6575: a question for the owner at the end of a post never reaches their Inbox.
const OWNER_CHAT = '00000000-0000-4000-8000-000000000004'
const post = async (sessionId: string, channelId: string, text: string) =>
  (
    (await tools(sessionId).channel_post?.({ label: 'x', channelId, text })) as {
      structuredContent: { posted: boolean; hint?: string }
    }
  ).structuredContent

test('a post that asks or offers something ends on an ask, a statement does not', () => {
  for (const text of [
    'The fix is ready. Want me to open an issue for it too?',
    'Done. Should I also run the tests',
    'If you want, I can open a PR for it.',
    'I can open a PR if you want.',
    'Let me know if I should deploy it.',
    'I found the cause. Shall I fix it? 🙂',
    '修好了，要不要我順便開 issue？',
    '需要我先跑一次測試嗎',
    '如果需要，我可以再開一個 PR。',
    '要我先回滾嗎？',
    '需要的話我再開一個 PR。',
    '部署完成，需要的話我可以再幫你開 issue。',
  ])
    expect([text, endsOnAsk(text)]).toEqual([text, true])
  for (const text of [
    'The refund account is empty.',
    'Is it deployed? Yes, v1.2.3 is live.',
    'I checked whether the job finished: it did.',
    '這是你需要我整理的報告。',
    '部署完成，已確認是否有錯誤：沒有。',
    'Deployed v1.2.3.',
    'If you would like the details, they are in the PR.',
    '如果需要細節，都在 PR 裡。',
  ])
    expect([text, endsOnAsk(text)]).toEqual([text, false])
})

test('a question at the end of a post in the owner’s 1:1 chat gets a hint to open a card', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })

  const result = await post('agent-a', OWNER_CHAT, 'Fixed. Want me to open an issue for it too?')

  // The post always goes out: the hint never holds it back.
  expect(appended).toHaveLength(1)
  expect(result).toMatchObject({ posted: true })
  expect(result.hint).toContain('request_user_decision')
})

test('a Task asking in its Bot’s chat with the owner gets the hint too', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seed('task-a', { parentSessionId: 'agent-a' })

  expect((await post('task-a', OWNER_CHAT, '要不要我先開 issue？')).hint).toBeDefined()
})

test('no hint for a statement, a group chat, a teammate’s chat or a card asked this turn', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seed(ALICE_DM, { kind: 'channel', userId: 'alice', agentSessionIds: ['agent-a'] })

  expect((await post('agent-a', OWNER_CHAT, 'The refund account is empty.')).hint).toBeUndefined()
  // Two Bots: a question there is for the group.
  expect((await post('agent-a', CHANNEL, 'Want me to take this one?')).hint).toBeUndefined()
  // A teammate's chat: the question is theirs to answer.
  expect((await post('agent-a', ALICE_DM, 'Want me to take this one?')).hint).toBeUndefined()

  runStartedAt = String(Date.now() - 60_000)
  await agentConversations().updateOne(
    { sessionId: 'agent-a' },
    {
      $set: {
        inputRequests: [
          { id: 'q', question: 'Open an issue?', askedAt: new Date(), status: 'open' },
        ] as never,
      },
    },
  )
  expect((await post('agent-a', OWNER_CHAT, 'Want me to open an issue?')).hint).toBeUndefined()
  expect(appended).toHaveLength(4)
})

test('a card left open from an earlier turn does not stand for this turn’s question', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await agentConversations().updateOne(
    { sessionId: 'agent-a' },
    {
      $set: {
        inputRequests: [
          {
            id: 'old',
            question: 'Pick a region?',
            askedAt: new Date(Date.now() - 3_600_000),
            status: 'open',
          },
        ] as never,
      },
    },
  )
  runStartedAt = String(Date.now() - 60_000)

  expect((await post('agent-a', OWNER_CHAT, 'Want me to open an issue?')).hint).toBeDefined()
  // When the run store cannot say when the turn started, any open card silences the hint.
  runStartedAt = null
  expect((await post('agent-a', OWNER_CHAT, 'Want me to open an issue?')).hint).toBeUndefined()
})

test('a post can carry its question as a card, opened in the same call', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  const decision = {
    category: 'preference',
    question: 'Open an issue for it too?',
    body: 'The fix is merged; an issue would track the follow-up.',
    options: ['Open one', 'Skip'],
  }
  // The card is the conversation owner's, whoever's message the turn answers.
  const ctx = {
    userId: 'teammate',
    conversationOwnerUserId: 'owner',
    teamId: 'team',
    sessionId: 'agent-a',
    locale: 'en',
  }
  const result = (await channelToolModule()
    .handlers(ctx)
    .channel_post?.({
      // Longer than request_user_decision's label takes; the card goes by its question.
      label: 'x'.repeat(200),
      channelId: OWNER_CHAT,
      text: 'Fixed. One question for you in the card below.',
      decision,
    })) as { structuredContent: { posted: boolean; hint?: string; decision: object } }

  expect(appended).toHaveLength(1)
  expect(result.structuredContent).toMatchObject({
    posted: true,
    decision: { status: 'awaiting_user_decision', question: decision.question },
  })
  expect(result.structuredContent.hint).toBeUndefined()
  const self = await agentConversations().findOne({ sessionId: 'agent-a' })

  expect(self?.inputRequests).toMatchObject([{ question: decision.question, status: 'open' }])
  // The post carries the card, live under it (#6602).
  expect(appended[0]?.messages[0]?.parts.at(-1)).toEqual({
    type: 'entity-ref',
    kind: 'decision',
    id: self?.inputRequests?.[0]?.id,
  })
})

test('a card opened with a post shows the post’s files', async () => {
  const team = '000000000000000000000001'
  const chat = '00000000-0000-4000-8000-000000000011'

  await seed(chat, { kind: 'channel', agentSessionIds: ['agent-p'], teamId: team })
  await seed('agent-p', { teamId: team })
  const get = spyOn(transfers, 'getTransferGroup').mockResolvedValue({
    groupId: 'shot',
    status: 'ready',
    direction: 'download',
  } as Awaited<ReturnType<typeof transfers.getTransferGroup>>)
  const ask = mock(() => Promise.resolve({ structuredContent: { requestId: 'card-1' } }))
  const module = spyOn(decisions, 'decisionToolModule').mockReturnValue({
    definitions: [],
    handlers: () => ({ request_user_decision: ask as never }),
  })

  try {
    await channelToolModule()
      .handlers({
        userId: 'teammate',
        teamId: team,
        sessionId: 'agent-p',
        locale: 'en',
      })
      .channel_post?.({
        label: 'x',
        channelId: chat,
        text: 'The screenshot is in the card below.',
        files: ['shot'],
        decision: { category: 'preference', question: 'Ship it?', body: 'See the screenshot.' },
      })
  } finally {
    module.mockRestore()
    get.mockRestore()
  }

  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ files: ['shot'] }))
})

test('a post carries the objects it is about, up to ten with its card; a Slack post none', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  const refs = Array.from({ length: 10 }, (_, i) => ({ kind: 'todo', id: `todo-${String(i)}` }))
  const decision = {
    category: 'preference',
    question: 'Open an issue?',
    body: 'For the follow-up.',
  }

  await tools('agent-a').channel_post?.({ label: 'x', channelId: OWNER_CHAT, text: 'Done.', refs })
  await tools('agent-a').channel_post?.({
    label: 'x',
    channelId: OWNER_CHAT,
    text: 'One more.',
    refs,
    decision,
  })
  const [plain, carded] = appended.map((data) => data.messages[0]?.parts.slice(1))

  expect(plain).toEqual(refs.map((ref) => ({ type: 'entity-ref', ...ref })))
  // The card takes the tenth place.
  expect(carded).toHaveLength(10)
  expect(carded?.at(-1)).toMatchObject({ type: 'entity-ref', kind: 'decision' })

  // Slack shows no Nuphos objects, and takes no part but the words.
  await seed(CHANNEL_SLACK, { kind: 'channel', external: 'slack', agentSessionIds: ['agent-a'] })
  const slackPost = spyOn(externalChat, 'externalPost').mockResolvedValue({ id: 'slack-ts' })

  try {
    await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: CHANNEL_SLACK,
      text: 'Hi.',
      refs,
    })
    expect(slackPost.mock.calls[0]?.[3]).toEqual([])
  } finally {
    slackPost.mockRestore()
  }
})

test('a post naming what someone in the chat cannot open gets a hint, and still goes out', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await agentConversations().updateOne(
    { sessionId: CHANNEL },
    { $set: { participantIds: ['alice'] } },
  )
  // Alice opens only the Trigger t-open; the owner opens everything.
  const resolve = spyOn(entityRefs, 'resolveEntityRefs').mockImplementation((refs, viewer) =>
    Promise.resolve(
      refs.map((ref) => ({
        ...ref,
        accessible: viewer.userId !== 'alice' || ref.id === 't-open',
      })),
    ),
  )
  const post = async (channelId: string, kind: string, id: string) =>
    (
      (await tools('agent-a').channel_post?.({
        label: 'x',
        channelId,
        text: 'Done.',
        refs: [{ kind, id }],
      })) as { structuredContent: { posted: boolean; hint?: string } }
    ).structuredContent

  try {
    for (const kind of ['todo', 'decision', 'trigger'])
      expect(await post(CHANNEL, kind, 'a1')).toMatchObject({
        posted: true,
        hint: expect.stringContaining('unavailable') as string,
      })
    expect((await post(CHANNEL, 'trigger', 't-open')).hint).toBeUndefined()
    expect((await post(OWNER_CHAT, 'todo', 'a1')).hint).toBeUndefined()
    expect(appended).toHaveLength(5)
  } finally {
    resolve.mockRestore()
  }
})

test('a card a post cannot carry is refused before anything is posted', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })

  for (const decision of [
    { category: 'credential', question: 'Your API key?', body: 'For the deploy.' },
    { category: 'preference', question: 'Open an issue?' },
  ]) {
    const result = await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'One question for you in the card below.',
      decision,
    })

    expect(result).toMatchObject({ isError: true })
  }
  expect(appended).toHaveLength(0)
})

test('a post whose card fails goes out without it, and says not to post again', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  const module = spyOn(decisions, 'decisionToolModule').mockReturnValue({
    definitions: [],
    handlers: () => ({ request_user_decision: () => Promise.reject(new Error('store down')) }),
  })
  const result = (await tools('agent-a').channel_post?.({
    label: 'x',
    channelId: OWNER_CHAT,
    text: 'One question for you in the card below.',
    decision: { category: 'preference', question: 'Open an issue?', body: 'For the follow-up.' },
  })) as { structuredContent: { posted: boolean; decision: { error: string; next: string } } }

  expect(appended).toHaveLength(1)
  expect(result.structuredContent).toMatchObject({
    posted: true,
    decision: { error: 'store down' },
  })
  expect(result.structuredContent.decision.next).toContain('do not post again')
  expect(appended[0]?.messages[0]?.parts).toHaveLength(1)
  module.mockRestore()
})

test('a card whose post fails is withdrawn, not left pointing at nothing', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  const postAs = spyOn(channelChat, 'postAsAgent').mockRejectedValue(new Error('chat down'))

  try {
    const result = await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'One question for you in the card below.',
      decision: { category: 'preference', question: 'Open an issue?', body: 'For the follow-up.' },
    })
    const self = await agentConversations().findOne({ sessionId: 'agent-a' })

    expect(result).toMatchObject({ isError: true })
    expect(self?.inputRequests ?? []).toHaveLength(0)
  } finally {
    postAs.mockRestore()
  }
})

test('a post the Bot can no longer make fails and withdraws its card', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  // The Bot left between the membership check and the post.
  const postAs = spyOn(channelChat, 'postAsAgent').mockResolvedValue(undefined)

  try {
    const result = await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'One question for you in the card below.',
      decision: { category: 'preference', question: 'Open an issue?', body: 'For the follow-up.' },
    })
    const self = await agentConversations().findOne({ sessionId: 'agent-a' })

    expect(result).toMatchObject({ isError: true })
    expect(result).not.toMatchObject({ structuredContent: { posted: true } })
    expect(self?.inputRequests ?? []).toHaveLength(0)
  } finally {
    postAs.mockRestore()
  }
})

// A Bot woken in a chat replies with channel_post; looking it up first is a silent round trip.
// A conversation in no chat keeps it deferred, out of its context.
test('only channel_post is loaded up front in Claude Code, and only in a chat', () => {
  const alwaysLoaded = (inChat: boolean) =>
    channelToolModule(inChat)
      .definitions.map(
        (definition) => definition as { name: string; _meta?: Record<string, unknown> },
      )
      .filter((definition) => definition._meta?.['anthropic/alwaysLoad'] === true)
      .map((definition) => definition.name)

  expect(alwaysLoaded(true)).toEqual(['channel_post'])
  expect(alwaysLoaded(false)).toEqual([])
})

test('a refusal logs who called, for which channel, and which check failed', async () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => null)
  const unknown = '00000000-0000-4000-8000-000000000003'
  const logged = () =>
    warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter(({ event }) => event === 'agent.channel.refused')
  const expected = (reason: string, channel: string, session = 'agent-a', member = session) => ({
    reason,
    session_id: session,
    member_session_id: member,
    team_id: 'team',
    channel_id: channel,
  })

  try {
    await seed('task-b', { parentSessionId: 'agent-b' })
    await seed('agent-c', { avatar: '07-ada' })
    await tools('agent-a').channel_read?.({ label: 'x', channelId: unknown })
    await tools('agent-c').channel_read?.({ label: 'x', channelId: CHANNEL })
    await tools('task-b').channel_post?.({ label: 'x', channelId: unknown, text: 'Secret words' })
    await agentConversations().updateOne({ sessionId: CHANNEL }, { $set: { teamId: 'other' } })
    await tools('agent-a').channel_read?.({ label: 'x', channelId: CHANNEL })

    expect(logged()).toMatchObject([
      expected('unknown_channel', unknown),
      expected('non_member', CHANNEL, 'agent-c'),
      expected('unknown_channel', unknown, 'task-b', 'agent-b'),
      expected('team_mismatch', CHANNEL),
    ])
    expect(JSON.stringify(logged())).not.toContain('Secret words')
  } finally {
    warn.mockRestore()
  }
})

const rendered = (toolCallId: string, artifactId: string, content: string) => ({
  type: 'tool-render_artifact',
  toolCallId,
  state: 'output-available',
  input: { artifactId, title: 'Report', kind: 'html', content },
})

async function seedTurn(sessionId: string, userId: string, index: number, parts: unknown[]) {
  await agentMessages().insertOne({
    sessionId,
    userId,
    index,
    messageId: `${sessionId}-${String(index)}`,
    role: 'assistant',
    parts,
  } as never)
}

/** The id another conversation's artifact, or one in a shared chat, is posted under. */
const apart = (artifactId: string, source: string) => {
  const whole = `${source}/${artifactId}`

  return `${artifactId}-${createHash('sha256').update(whole).digest('hex').slice(0, 8)}`
}

const postedIds = () =>
  appended.map((entry) =>
    entry.messages[0]?.parts
      .slice(1)
      .map((part) => (part as { input: { artifactId: string } }).input.artifactId),
  )

/** The same call as a saved turn stores it. */
const saved = (toolCallId: string, artifactId: string, content: string) => ({
  ...rendered(toolCallId, artifactId, content),
  type: 'tool',
  toolName: 'render_artifact',
})

test('a post carries the newest version of an artifact a Task of the owner rendered (#9029)', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seed('task-report')
  await seedTurn('task-report', 'owner', 0, [rendered('call-1', 'report', '<h1>v1</h1>')])
  await seedTurn('task-report', 'owner', 1, [saved('call-2', 'report', '<h1>v2</h1>')])

  expect(
    await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'The report is ready.',
      artifacts: [{ artifactId: 'report', threadId: 'task-report' }],
    }),
  ).toMatchObject({ structuredContent: { posted: true } })
  expect(appended[0]?.messages[0]?.parts.slice(1)).toEqual([
    rendered('call-2', apart('report', 'task-report'), '<h1>v2</h1>'),
  ])
})

test('a post carries an artifact from the turn still running', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  const { input } = rendered('call-live', 'report', '<h1>now</h1>')
  const frame = (event: object) => `data: ${JSON.stringify(event)}\n\n`

  agentRuns.set('live', {
    userId: 'owner',
    sessionId: 'agent-a',
    done: false,
    createdAt: Date.now(),
    lastFrameAt: Date.now(),
    frames: [
      frame({
        type: 'tool-input-available',
        toolCallId: 'call-live',
        toolName: 'render_artifact',
        input,
      }),
      frame({ type: 'tool-output-available', toolCallId: 'call-live', output: {} }),
    ],
  } as never)
  try {
    await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'Here.',
      artifacts: [{ artifactId: 'report' }],
    })
    expect(appended[0]?.messages[0]?.parts.slice(1)).toEqual([
      rendered('call-live', 'report', '<h1>now</h1>'),
    ])
  } finally {
    agentRuns.delete('live')
  }
})

test('two Bots’ artifacts of one name stay apart in the chat they share', async () => {
  await seedTurn('agent-a', 'owner', 0, [rendered('call-a', 'report', 'a')])
  await seedTurn('agent-b', 'owner', 0, [rendered('call-b', 'report', 'b')])

  for (const bot of ['agent-a', 'agent-b'])
    await tools(bot).channel_post?.({
      label: 'x',
      channelId: CHANNEL,
      text: 'Mine.',
      artifacts: [{ artifactId: 'report' }],
    })
  expect(postedIds()).toEqual([[apart('report', 'agent-a')], [apart('report', 'agent-b')]])
})

test('an artifact named twice is sent once, and a failed call is not sent', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seedTurn('agent-a', 'owner', 0, [rendered('call-1', 'report', 'good')])
  const frame = (event: object) => `data: ${JSON.stringify(event)}\n\n`
  const { input } = rendered('call-bad', 'report', 'bad')

  agentRuns.set('live', {
    userId: 'owner',
    sessionId: 'agent-a',
    done: false,
    createdAt: Date.now(),
    lastFrameAt: Date.now(),
    frames: [
      frame({
        type: 'tool-input-available',
        toolCallId: 'call-bad',
        toolName: 'render_artifact',
        input,
      }),
      frame({ type: 'tool-output-error', toolCallId: 'call-bad', errorText: 'No.' }),
    ],
  } as never)
  try {
    await tools('agent-a').channel_post?.({
      label: 'x',
      channelId: OWNER_CHAT,
      text: 'Here.',
      artifacts: [{ artifactId: 'report' }, { artifactId: 'report' }],
    })
    expect(appended[0]?.messages[0]?.parts.slice(1)).toEqual([rendered('call-1', 'report', 'good')])
  } finally {
    agentRuns.delete('live')
  }
})

const refusal = async (channelId: string, artifacts: object[], text = 'No.') => {
  const result = await tools('agent-a').channel_post?.({
    label: 'x',
    channelId,
    text,
    artifacts,
  })

  expect(result).toMatchObject({ isError: true })

  return JSON.stringify(result)
}

test('a post cannot carry a missing artifact, one from outside the owner’s team, or any to Slack', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seed(CHANNEL_SLACK, { kind: 'channel', external: 'slack', agentSessionIds: ['agent-a'] })
  await seed('alice-task', { userId: 'alice' })
  await seed('other-team-task', { teamId: 'other-team' })
  await seedTurn('alice-task', 'alice', 0, [rendered('call-1', 'report', 'secret')])
  await seedTurn('other-team-task', 'owner', 0, [rendered('call-2', 'report', 'secret')])
  await seedTurn('agent-a', 'owner', 0, [rendered('call-3', 'mine', 'mine')])

  expect(await refusal(OWNER_CHAT, [{ artifactId: 'report' }])).toContain('No artifact')
  for (const threadId of ['alice-task', 'other-team-task'])
    expect(await refusal(OWNER_CHAT, [{ artifactId: 'report', threadId }])).toContain(
      'not one of your owner’s',
    )
  expect(await refusal(CHANNEL_SLACK, [{ artifactId: 'mine' }])).toContain(
    'This chat shows no artifacts',
  )
  expect(appended).toHaveLength(0)
})

test('a post cannot carry an artifact in an end-to-end encrypted team', async () => {
  await seed(OWNER_CHAT, { kind: 'channel', agentSessionIds: ['agent-a'] })
  await seedTurn('agent-a', 'owner', 0, [rendered('call-1', 'mine', 'mine')])
  const capabilities = spyOn(teamEncryption, 'teamCapabilities').mockResolvedValue({
    plaintextTurns: false,
  } as never)

  try {
    // Sealed words, so only the artifact is left to refuse.
    expect(
      await refusal(OWNER_CHAT, [{ artifactId: 'mine' }], `e2e1.1.${'A'.repeat(60)}`),
    ).toContain('A chat cannot carry an artifact')
    expect(appended).toHaveLength(0)
  } finally {
    capabilities.mockRestore()
  }
})
