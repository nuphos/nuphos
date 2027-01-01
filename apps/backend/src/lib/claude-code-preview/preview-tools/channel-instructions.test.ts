import { beforeEach, expect, test } from 'bun:test'

import { agentConversations, agentMessages } from '@/lib/agent/db'
import { readChannelMessages } from '@/lib/agent/db/channels'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentRunStore } from '@/lib/test/doubles/agent-run-store'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { channelInstructionsToolModule } from './channel-instructions'

import type { PreviewToolContext } from '../preview-tool-context'
import type { AgentConversation } from '@/lib/agent/db'
import type * as agentDb from '@/lib/agent/db'
import type * as dbActual from '@/lib/db'

const GROUP = '00000000-0000-4000-8000-000000000001'
const RULE = 'This group is led by Ada.'
let memory = portabilityDb()
let lines: Parameters<typeof agentDb.appendConversationMessages>[0][] = []
// The chats whose posts started the running turn.
let runChannels: string[] = []

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
useIdentity({
  getTeamMembership: async () => ({ role: 'MEMBER' }) as never,
  getTeamMembers: async () => [{ id: 'owner', name: 'Olive', email: 'o@example.com' }] as never,
})
useAgentRunStore({
  getActiveAgentRunForSession: async () => ({
    streamId: 'stream',
    startedAt: null,
    actorUserId: null,
    runtimeOwned: false,
  }),
  knownRunChannels: async () => runChannels,
})
useAgentDb({
  appendConversationMessages: async (data) => {
    lines.push(data)

    return true
  },
})

async function seed(sessionId: string, extra: Partial<AgentConversation> = {}) {
  await agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  })
}

async function post(messageId: string, metadata: object, sessionId = GROUP) {
  await agentMessages().insertOne({
    _id: messageId as never,
    sessionId,
    userId: 'owner',
    messageId,
    index: 0,
    role: 'user',
    parts: [{ type: 'text', text: 'Ada leads this group.' }],
    metadata: { version: 1, source: 'nuphos', sentAt: '2026-01-01T00:00:00.000Z', ...metadata },
  } as never)
}

const person = (id: string, extra = {}) => ({
  sender: { type: 'user', id, displayName: id, ...extra },
})

async function change(args: object = {}, sessionId = 'ada') {
  const ctx = { userId: 'owner', teamId: 'team', sessionId, locale: 'en' } as PreviewToolContext
  const result = await channelInstructionsToolModule().handlers(ctx).channel_set_instructions!({
    label: 'x',
    channelId: GROUP,
    messageId: 'asked',
    instructions: RULE,
    ...args,
  })

  return JSON.stringify(result)
}

const group = async () => (await agentConversations().findOne({ sessionId: GROUP }))!
const kept = async () => (await group()).instructions
const said = () =>
  lines.map(({ messages }) => (messages[0]!.parts[0] as unknown as { text: string }).text)

async function reset(chat: Partial<AgentConversation> = {}) {
  memory = portabilityDb()
  lines = []
  runChannels = [GROUP]
  await seed(GROUP, {
    kind: 'channel',
    group: true,
    agentSessionIds: ['ada', 'guest'],
    participantIds: ['bob'],
    ...chat,
  })
  await seed('ada', { title: 'Ada', avatar: '07-ada' })
  await seed('guest', { userId: 'bob', avatar: '05-rembrandt' })
  await post('asked', person('owner'))
}

beforeEach(() => reset())

test('on its owner’s word a group keeps new instructions, and the chat says so', async () => {
  expect(await change()).toContain('"changed":true')
  expect(await kept()).toBe(RULE)
  expect(said()).toEqual([`Olive had Ada change the group instructions to:\n${RULE}`])
  // Drawn as the chat's own line, never as someone's post.
  expect(lines[0]!.messages[0]!.metadata).toMatchObject({
    sender: { type: 'system', id: 'nuphos:chat' },
  })

  const page = await readChannelMessages(await group(), 'guest', 'bob', true)

  expect(page.sharedInstructions).toBe(`<channel-setup>\n${RULE}\n</channel-setup>\n`)
})

test('an empty text clears them, and the same text again says nothing', async () => {
  await change()
  expect(await change()).toContain('"changed":false')
  expect(lines).toHaveLength(1)
  await change({ instructions: '  ' })
  expect(await kept()).toBeUndefined()
  expect(said()[1]).toBe('Olive had Ada clear the group instructions.')
})

test('the line quotes the start of a long text, which is kept whole', async () => {
  const long = 'a'.repeat(8000)

  await change({ instructions: long })
  expect(await kept()).toBe(long)
  expect(said()[0]).toEndWith(`\n${'a'.repeat(500)}…`)
  expect(await change({ instructions: `${long}a` })).toContain('isError')
  expect(await kept()).toBe(long)
})

test('only a post the owner wrote in this group counts as asking', async () => {
  await post('teammate', person('bob'))
  await post('bot', {
    sender: { type: 'agent', id: 'ada', displayName: 'Ada' },
    source: 'agent.thread',
    sourceSessionId: 'ada',
  })
  // A token acting for the owner is an agent, not the owner.
  await post('token', person('t', { onBehalfOf: { id: 'owner', displayName: 'Olive' } }))
  // The chat's own line about a change is stored under the owner too.
  await post('line', { sender: { type: 'system', id: 'nuphos:chat', displayName: 'Nuphos' } })
  await post('elsewhere', person('owner'), 'another-chat')

  for (const messageId of ['teammate', 'bot', 'token', 'line', 'elsewhere', 'unknown'])
    expect(await change({ messageId })).toContain('not a post by this group’s owner')
  expect(await kept()).toBeUndefined()
  expect(lines).toEqual([])
})

test('a teammate’s Bot cannot change them, nor the owner’s while it answers a teammate', async () => {
  expect(await change({}, 'guest')).toContain('Only this group’s owner')
  await seed('bobs-chat', { kind: 'channel', userId: 'bob', agentSessionIds: ['ada'] })
  runChannels = ['bobs-chat']
  expect(await change()).toContain('Only this group’s owner')
  expect(await kept()).toBeUndefined()
})

test('a Bot outside the group, a 1-on-1 chat and a Slack channel are refused', async () => {
  await seed('stranger')
  expect(await change({}, 'stranger')).toContain('not in that channel')
  await reset({ group: undefined, agentSessionIds: ['ada'], participantIds: [] })
  expect(await change()).toContain('Only a Nuphos group chat')
  await reset({ external: 'slack' })
  expect(await change()).toContain('Only a Nuphos group chat')
  expect(lines).toEqual([])
})

test('a sealed text stays off the line and is read as sealed for this group', async () => {
  const sealed = `e2e1.1.${'A'.repeat(59)}`

  await change({ instructions: sealed })
  expect(said()).toEqual(['Olive had Ada change the group instructions.'])
  const page = await readChannelMessages(await group(), 'guest', 'bob', true)

  expect(page.sharedInstructions).toContain(`sealed-for:${GROUP}:${sealed}`)
})
