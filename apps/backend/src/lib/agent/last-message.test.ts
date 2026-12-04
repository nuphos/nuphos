import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agentConversations, agentMessages } from './db'
import { lastMessage } from './last-message'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

// Which collections a call opened, to tell whether it looked anything else up.
const opened: string[] = []

useDb({
  db: () => ({
    ...memory,
    collection: (name: string) => {
      opened.push(name)

      return memory.collection(name)
    },
  }),
})

const chat = { sessionId: 'chat', userId: 'me' }
const channel = { ...chat, kind: 'channel' }

async function post(
  parts: unknown[],
  sender?: { type: 'user' | 'agent'; id: string; name: string },
) {
  await agentMessages().insertOne({
    ...chat,
    index: 0,
    parts,
    ...(sender
      ? {
          metadata: {
            version: 1,
            sender: { type: sender.type, id: sender.id, displayName: sender.name },
            source: sender.type === 'user' ? 'nuphos' : 'agent.thread',
            ...(sender.type === 'agent' ? { sourceSessionId: sender.id } : {}),
            sentAt: new Date().toISOString(),
          },
        }
      : {}),
  } as never)
}

describe('lastMessage', () => {
  beforeEach(() => {
    memory = portabilityDb()
  })

  test('skips a system wake-up and shows what was last said', async () => {
    await agentMessages().insertOne({
      ...chat,
      index: 0,
      parts: [{ type: 'text', text: 'Hello there' }],
    } as never)
    await agentMessages().insertOne({
      ...chat,
      index: 1,
      parts: [{ type: 'text', text: 'New messages in a Nuphos channel' }],
      metadata: {
        version: 1,
        sender: { type: 'system', id: 'channel:x' },
        source: 'agent.resource',
      },
    } as never)

    expect(await lastMessage(chat, 'me')).toEqual({ text: 'Hello there' })
  })

  test('an empty chat has none', async () => {
    expect(await lastMessage(chat, 'me')).toBeUndefined()
  })

  test("an agent's reply previews its last text, not its tool calls", async () => {
    await post([
      { type: 'text', text: 'Checking.' },
      { type: 'tool-bash', output: 'x'.repeat(1000) },
      { type: 'text', text: '**Done**, all green.' },
    ])

    expect(await lastMessage(chat, 'me')).toEqual({ text: 'Done, all green.' })
  })

  test('a file-only message has empty text', async () => {
    await post([{ type: 'transfer-upload', groupId: 'g', files: [] }])

    expect(await lastMessage(chat, 'me')).toEqual({ text: '' })
  })

  test('a tool-only message falls back to the newest one with text', async () => {
    // The test store ignores sort, so posts go in newest first.
    await post([{ type: 'tool-bash' }])
    await post([{ type: 'text', text: 'Working on it.' }])

    expect(await lastMessage(chat, 'me')).toEqual({ text: 'Working on it.' })
  })

  test('a group chat names a person by first name and an agent by its title', async () => {
    await post([{ type: 'text', text: 'hi' }], { type: 'user', id: 'ann', name: 'Ann Lee' })
    expect(await lastMessage(channel, 'me')).toEqual({ text: 'hi', from: 'Ann' })

    memory = portabilityDb()
    await post([{ type: 'text', text: 'ok' }], { type: 'agent', id: 'a1', name: 'Code Reviewer' })
    expect(await lastMessage(channel, 'me')).toEqual({ text: 'ok', from: 'Code Reviewer' })
  })

  test('a group chat names an agent by its current title, and only a group chat looks it up', async () => {
    await agentConversations().insertOne({
      sessionId: 'a1',
      userId: 'me',
      teamId: 'team',
      title: 'Account Manager',
    } as never)
    await post([{ type: 'text', text: 'ok' }], { type: 'agent', id: 'a1', name: 'CSM' })

    expect(await lastMessage({ ...channel, teamId: 'team' }, 'me')).toEqual({
      text: 'ok',
      from: 'Account Manager',
    })
    opened.length = 0
    expect(await lastMessage({ ...chat, teamId: 'team' }, 'me')).toEqual({ text: 'ok' })
    expect(opened).not.toContain('agent_conversations')
  })

  test("the viewer's own post and a 1:1 chat carry no sender", async () => {
    await post([{ type: 'text', text: 'hi' }], { type: 'user', id: 'me', name: 'Me' })
    expect(await lastMessage(channel, 'me')).toEqual({ text: 'hi', mine: true })
    expect(await lastMessage(chat, 'ann')).toEqual({ text: 'hi' })
  })

  test("the viewer's own post says so in a Bot's 1:1 chat too", async () => {
    await post([{ type: 'text', text: 'hi' }], { type: 'user', id: 'me', name: 'Me' })
    expect(await lastMessage(chat, 'me')).toEqual({ text: 'hi', mine: true })
  })

  test('markdown reads as plain text, a link cut short included', async () => {
    await post([
      {
        type: 'text',
        text: `Fixed in [CLI 0.17.1](https://x.io/r) by \`npm i\`. ${'a'.repeat(230)} [docs](https://x.io/docs/long`,
      },
    ])

    expect((await lastMessage(chat, 'me'))?.text).toBe(
      `Fixed in CLI 0.17.1 by npm i. ${'a'.repeat(230)} docs`,
    )
  })

  test('long text is cut short', async () => {
    await post([{ type: 'text', text: 'a'.repeat(1000) }])

    expect((await lastMessage(chat, 'me'))?.text).toHaveLength(300)
  })
})
