import { beforeEach, describe, expect, spyOn, test } from 'bun:test'

import { agentConversations, agentMessages } from '@/lib/agent/db'
import { channelToolModule } from '@/lib/claude-code-preview/preview-tools/channels'
import * as transfers from '@/lib/file-transfer/service'
import { AppError } from '@/lib/errors'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useSlackAgentBot } from '@/lib/test/doubles/slack-agent-bot'
import { useSlackApi } from '@/lib/test/doubles/slack-api'
import { useSlackInstallations } from '@/lib/test/doubles/slack-installations'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type { AgentConversation } from '@/lib/agent/db'
import type { PreviewToolContext } from '@/lib/claude-code-preview/preview-tool-context'
import type * as dbActual from '@/lib/db'

const TEAM = '69e989027ab63e8d6a0ffcb6'
const RECORD = '00000000-0000-4000-8000-000000000021'
const CHAT = '00000000-0000-4000-8000-000000000022'
let memory = portabilityDb()
let posted: Record<string, unknown>[] = []
let uploads: Record<string, unknown>[] = []
let slackFails = false
let scope = 'chat:write'
// A token that refuses a custom name, whatever its stored scope says.
let refusesName = false

useDb({ db: (() => memory) as unknown as typeof dbActual.db })
// The in-memory store has no bulkWrite, so the append writes each row itself.
useAgentDb({
  appendConversationMessages: async ({ sessionId, userId, messages }) => {
    const stored = await agentMessages().find({ sessionId, userId }).toArray()

    for (const [offset, message] of messages.entries())
      await agentMessages().insertOne({
        sessionId,
        userId,
        index: stored.length + offset,
        messageId: message.id,
        role: message.role,
        parts: message.parts,
        metadata: message.metadata,
      } as never)
    await agentConversations().updateOne(
      { sessionId },
      { $set: { messageCount: stored.length + messages.length } },
    )

    return true
  },
})
useIdentity({ getTeamMembership: () => Promise.resolve({ role: 'MEMBER' } as never) })
useSlackAgentBot({
  getSlackChannelMapping: (slackWorkspaceId: string, slackChannelId: string) =>
    Promise.resolve(
      (slackWorkspaceId === 'T1' && slackChannelId === 'C1'
        ? { slackWorkspaceId, slackChannelId, teamId: TEAM, externalChatId: RECORD, enabled: true }
        : null) as never,
    ),
  getSlackChannelMappingByExternalChat: (externalChatId: string) =>
    Promise.resolve(
      (externalChatId === RECORD
        ? { slackWorkspaceId: 'T1', slackChannelId: 'C1', teamId: TEAM, enabled: true }
        : null) as never,
    ),
})
useSlackInstallations({
  resolveSlackBotForWorkspace: () =>
    Promise.resolve({ botToken: 'xoxb-1', botUserId: 'UBOT', binding: { scope } } as never),
})
useSlackApi({
  slackApiGet: (_token: string, method: string, params: Record<string, unknown>) => {
    uploads.push({ method, ...params })

    return Promise.resolve({
      ok: true,
      upload_url: 'https://slack.test/up',
      file_id: 'F1',
    } as never)
  },
  slackApi: (_token: string, method: string, body: Record<string, unknown>) => {
    if (slackFails) return Promise.reject(new Error('channel_not_found'))
    if (refusesName && body.username)
      return Promise.reject(new AppError(502, 'slack_api_error', 'missing_scope'))
    if (method === 'files.completeUploadExternal') {
      uploads.push({ method, ...body })

      return Promise.resolve({ ok: true } as never)
    }
    posted.push({ method, ...body })

    return Promise.resolve({ ok: true, ts: `20.${String(posted.length)}` } as never)
  },
})

const seed = (sessionId: string, extra: Partial<AgentConversation>) =>
  agentConversations().insertOne({
    sessionId,
    userId: 'owner',
    teamId: TEAM,
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  })

/** A Slack message the record holds, as the inbound path stores it. */
const slackPost = (index: number, ts: string, replyToTs?: string) =>
  agentMessages().insertOne({
    sessionId: RECORD,
    userId: 'owner',
    index,
    messageId: `slack:C1:${ts}`,
    role: 'user',
    parts: [{ type: 'text', text: `message ${ts}` }],
    metadata: {
      version: 1,
      sender: { type: 'user', id: 'slack:T1:U1', displayName: 'Someone' },
      source: 'slack',
      sentAt: new Date().toISOString(),
      unattested: true,
      ...(replyToTs
        ? { replyTo: { id: `slack:C1:${replyToTs}`, authorName: 'Someone', text: 'root' } }
        : {}),
    },
  } as never)

const post = (args: Record<string, unknown>) =>
  channelToolModule()
    .handlers({
      userId: 'owner',
      teamId: TEAM,
      sessionId: 'bot',
      locale: 'en',
    } as PreviewToolContext)
    .channel_post?.({ label: 'Answer', ...args })

beforeEach(async () => {
  memory = portabilityDb()
  posted = []
  uploads = []
  slackFails = false
  scope = 'chat:write'
  refusesName = false
  await seed(RECORD, { kind: 'channel', external: 'slack', agentSessionIds: ['bot'] })
  await seed(CHAT, { kind: 'channel', agentSessionIds: ['bot'] })
  await seed('bot', { title: 'Deploy Bot', avatar: '07-ada' })
  await slackPost(0, '10.1')
  await slackPost(1, '10.2', '10.1')
})

describe("a Bot's post in a Slack channel's external chat", () => {
  test('goes to the Slack channel, under the Bot’s name, and keeps Slack’s id', async () => {
    expect(
      await post({ channelId: RECORD, text: 'Deploy is **done**.', replyTo: 0 }),
    ).toMatchObject({
      structuredContent: { posted: true },
    })

    expect(posted).toEqual([
      expect.objectContaining({
        method: 'chat.postMessage',
        channel: 'C1',
        text: '*Deploy Bot*\nDeploy is *done*.',
      }),
    ])
    expect(posted[0]).not.toHaveProperty('thread_ts')
    expect(await agentMessages().countDocuments({ messageId: 'slack:C1:20.1' })).toBe(1)
  })

  test('with the customize scope, Slack shows the Bot’s name itself', async () => {
    scope = 'chat:write,chat:write.customize'
    await post({ channelId: RECORD, text: 'Done.', replyTo: 0 })

    expect(posted[0]).toMatchObject({ text: 'Done.', username: 'Deploy Bot' })
  })

  test('a token without the customize scope still posts, under the app with the Bot’s name first', async () => {
    scope = 'chat:write,chat:write.customize'
    refusesName = true

    expect(await post({ channelId: RECORD, text: 'Done.', replyTo: 0 })).toMatchObject({
      structuredContent: { posted: true },
    })
    expect(posted).toEqual([expect.objectContaining({ text: '*Deploy Bot*\nDone.' })])
    expect(posted[0]).not.toHaveProperty('username')
  })

  test('an answer stays at the same level as the Slack message it answers', async () => {
    await post({ channelId: RECORD, text: 'On it.', replyTo: 0 })
    await post({ channelId: RECORD, text: 'Also this.', replyTo: 1 })
    // An answer to the Bot's own reply in that thread stays in the same thread.
    await post({ channelId: RECORD, text: 'And more.', replyTo: 3 })

    expect(posted.map((call) => call.thread_ts)).toEqual([undefined, '10.1', '10.1'])
  })

  test('answering a Bot top-level answer also stays top-level', async () => {
    await post({ channelId: RECORD, text: 'First.', replyTo: 0 })
    await post({ channelId: RECORD, text: 'Second.', replyTo: 2 })

    expect(posted.map((call) => call.thread_ts)).toEqual([undefined, undefined])
  })

  test('answers in an existing Slack thread even if its root was never ingested', async () => {
    await slackPost(2, '10.3')
    await agentMessages().updateOne(
      { sessionId: RECORD, messageId: 'slack:C1:10.3' },
      { $set: { 'metadata.slackThreadTs': '9.9' } },
    )
    await post({ channelId: RECORD, text: 'In the thread.', replyTo: 2 })

    expect(posted[0]?.thread_ts).toBe('9.9')
  })

  test('a proactive Slack post without a reply target stays top-level', async () => {
    const result = await post({ channelId: RECORD, text: 'Status update.' })

    expect(result).toMatchObject({ structuredContent: { posted: true } })
    expect(posted[0]).toMatchObject({ channel: 'C1', text: '*Deploy Bot*\nStatus update.' })
    expect(posted[0]).not.toHaveProperty('thread_ts')
  })

  describe('with inThread', () => {
    test('an answer to a top-level message opens a thread under it', async () => {
      await post({ channelId: RECORD, text: 'On it.', replyTo: 0, inThread: true })

      expect(posted[0]?.thread_ts).toBe('10.1')
    })

    test('a follow-up to the Bot’s own top-level answer lands in that same thread', async () => {
      await post({ channelId: RECORD, text: 'On it.', replyTo: 0 })
      await post({ channelId: RECORD, text: 'Also this.', replyTo: 2, inThread: true })

      expect(posted.map((call) => call.thread_ts)).toEqual([undefined, '10.1'])
    })

    test('a reply inside a thread stays in that thread', async () => {
      await post({ channelId: RECORD, text: 'In there.', replyTo: 1, inThread: true })

      expect(posted[0]?.thread_ts).toBe('10.1')
    })

    test('a post that answers nothing stays in the channel', async () => {
      const result = await post({ channelId: RECORD, text: 'Status update.', inThread: true })

      expect(result).toMatchObject({ structuredContent: { posted: true } })
      expect(posted[0]).not.toHaveProperty('thread_ts')
    })

    test('an ordinary Nuphos chat ignores it', async () => {
      const result = await post({ channelId: CHAT, text: 'Hello.', inThread: true })

      expect(result).toMatchObject({ structuredContent: { posted: true } })
      expect(posted).toEqual([])
      expect(await agentMessages().countDocuments({ sessionId: CHAT })).toBe(1)
    })
  })

  test('the tool says what inThread does', () => {
    const definition = channelToolModule().definitions.find(
      (tool) => (tool as { name: string }).name === 'channel_post',
    ) as { description: string; inputSchema: { properties: Record<string, { type: string }> } }

    // The sentence may be reworded; what must stay is that the tool speaks of the flag.
    expect(definition.description).toContain('inThread')
    expect(definition.inputSchema.properties.inThread?.type).toBe('boolean')
  })

  test('a post Slack refuses fails the call, and the record keeps nothing', async () => {
    slackFails = true

    expect(await post({ channelId: RECORD, text: 'Hello.', replyTo: 0 })).toMatchObject({
      isError: true,
    })
    expect(await agentMessages().countDocuments({ 'metadata.sender.type': 'agent' })).toBe(0)
  })

  test('files are uploaded into the thread of the post that carries them', async () => {
    const group = {
      groupId: 'g1',
      status: 'ready',
      direction: 'download',
      files: [
        { fileName: 'chart.svg', size: 4, status: 'ready', downloadUrl: 'https://s3.test/chart' },
      ],
    }
    const ready = spyOn(transfers, 'getTransferGroup').mockResolvedValue(
      group as unknown as Awaited<ReturnType<typeof transfers.getTransferGroup>>,
    )
    const resolved = spyOn(transfers, 'resolveDownloads').mockResolvedValue(
      group as unknown as Awaited<ReturnType<typeof transfers.resolveDownloads>>,
    )
    const realFetch = globalThis.fetch

    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) =>
      new Response(init?.method === 'POST' ? 'OK' : new Uint8Array([1, 2, 3, 4]), {
        status: 200,
      })) as typeof fetch
    try {
      const result = await post({ channelId: RECORD, text: 'See file.', files: ['g1'] })

      expect(result).toMatchObject({ structuredContent: { posted: true, files: 1 } })
      expect(posted[0]).toMatchObject({ method: 'chat.postMessage', channel: 'C1' })
      expect(uploads).toEqual([
        { method: 'files.getUploadURLExternal', filename: 'chart.svg', length: 4 },
        {
          method: 'files.completeUploadExternal',
          files: [{ id: 'F1', title: 'chart.svg' }],
          channel_id: 'C1',
          thread_ts: '20.1',
        },
      ])
      expect(await agentMessages().countDocuments({ 'metadata.sender.type': 'agent' })).toBe(1)
    } finally {
      globalThis.fetch = realFetch
      resolved.mockRestore()
      ready.mockRestore()
    }
  })

  test('files that cannot be found fail the call before anything is posted', async () => {
    const ready = spyOn(transfers, 'getTransferGroup').mockResolvedValue({
      groupId: 'g1',
      status: 'ready',
      direction: 'download',
    } as Awaited<ReturnType<typeof transfers.getTransferGroup>>)
    const gone = spyOn(transfers, 'resolveDownloads').mockRejectedValue(new Error('expired'))

    try {
      expect(await post({ channelId: RECORD, text: 'See file.', files: ['g1'] })).toMatchObject({
        isError: true,
      })
      expect(posted).toEqual([])
    } finally {
      gone.mockRestore()
      ready.mockRestore()
    }
  })

  test('a post in an ordinary Nuphos chat never reaches Slack', async () => {
    await post({ channelId: CHAT, text: 'Hello.' })

    expect(posted).toEqual([])
    expect(await agentMessages().countDocuments({ sessionId: CHAT })).toBe(1)
  })
})

describe("a channel that is a Bot's chat", () => {
  test('takes posts from its Bot and the Bot’s Tasks, and from no one else', async () => {
    const { mayPostToSlackChannel } = await import('@/lib/slack/external-chat-post')

    await seed('task', { parentSessionId: 'bot' })
    await seed('other-bot', { title: 'Other Bot', avatar: '03-kim' })
    await seed('other-task', { parentSessionId: 'other-bot' })
    await seed('plain', {})

    const may = async (sessionId: string) => await mayPostToSlackChannel(sessionId, 'T1', 'C1')

    expect(await may('bot')).toBe(true)
    expect(await may('task')).toBe(true)
    expect(await may('other-bot')).toBe(false)
    expect(await may('other-task')).toBe(false)
    expect(await may('plain')).toBe(false)
  })

  test('an ordinary channel takes anyone’s post', async () => {
    const { mayPostToSlackChannel } = await import('@/lib/slack/external-chat-post')

    await seed('plain', {})

    expect(await mayPostToSlackChannel('plain', 'T1', 'C2')).toBe(true)
  })
})
