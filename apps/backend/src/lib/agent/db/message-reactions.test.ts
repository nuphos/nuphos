import { beforeEach, describe, expect, test } from 'bun:test'

import { serializeMessageDoc } from '@/routes/agent/errors'
import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import {
  groupReactions,
  isPersonMessage,
  MAX_REACTION_EMOJI,
  MAX_REACTIONS,
  normalizeReactionEmoji,
  setMessageReaction,
} from './message-reactions'
import { agentConversations, agentMessages } from './shared'

import type { AgentMessageReaction } from './shared'
import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

const by = (id: string) => ({ type: 'user' as const, id, name: id })
const reaction = (emoji: string, id: string): AgentMessageReaction => ({
  emoji,
  by: by(id),
  at: new Date(),
})

beforeEach(async () => {
  memory = portabilityDb()
  await agentMessages().insertOne({
    sessionId: 's',
    userId: 'owner',
    messageId: 'm',
    index: 0,
    role: 'user',
    parts: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  })
})

describe('normalizeReactionEmoji', () => {
  test('takes one emoji, sequences and flags included', () => {
    for (const emoji of ['👍', '👍🏽', '🧑‍💻', '🇹🇼', '1️⃣', '❤️'])
      expect(normalizeReactionEmoji(emoji)).toBe(emoji)
  })

  test('spells a text-style symbol with its emoji presentation', () => {
    expect(normalizeReactionEmoji('❤')).toBe('❤️')
  })

  test('refuses anything else', () => {
    for (const value of ['', 'ok', '👍👍', '👍 ', '<script>', 1, null, '👍'.repeat(20)])
      expect(normalizeReactionEmoji(value)).toBeNull()
  })
})

describe('isPersonMessage', () => {
  const meta = (type: 'user' | 'agent') => ({
    version: 1 as const,
    sender: { type, id: 'x', displayName: 'X' },
    source: type === 'user' ? ('nuphos' as const) : ('agent.thread' as const),
    sourceSessionId: 'x',
    sentAt: '2026-12-01T00:00:00Z',
  })

  test('a person’s message, or the owner’s own without metadata', () => {
    expect(isPersonMessage({ role: 'user', metadata: meta('user') })).toBe(true)
    expect(isPersonMessage({ role: 'user' })).toBe(true)
  })

  test('not an agent’s, an assistant’s, or one whose metadata does not read', () => {
    expect(isPersonMessage({ role: 'user', metadata: meta('agent') })).toBe(false)
    expect(isPersonMessage({ role: 'assistant' })).toBe(false)
    expect(isPersonMessage({ role: 'user', metadata: { version: 2 } as never })).toBe(false)
  })
})

describe('setMessageReaction', () => {
  const set = (emoji: string, id: string, action: 'add' | 'remove' = 'add') =>
    setMessageReaction({
      sessionId: 's',
      ownerUserId: 'owner',
      messageId: 'm',
      emoji,
      actor: by(id),
      action,
    })

  test('reports whether anything changed', async () => {
    expect(await set('👍', 'a')).toEqual({ ok: true, changed: true })
    expect(await set('👍', 'a')).toEqual({ ok: true, changed: false })
    expect(await set('👍', 'a', 'remove')).toEqual({ ok: true, changed: true })
    expect(await set('👍', 'a', 'remove')).toEqual({ ok: true, changed: false })
  })

  test('caps distinct emoji, and reactions in all', async () => {
    const emoji = '😀 😁 😂 🤣 😃 😄 😅 😆 😉 😊 😋 😎 😍 😘 🥰 😗 😙 😚 🙂 🤗'.split(' ')

    expect(emoji).toHaveLength(MAX_REACTION_EMOJI)
    await agentMessages().updateOne(
      { messageId: 'm' },
      { $set: { reactions: emoji.map((e) => reaction(e, 'a')) } },
    )
    expect(await set('🤔', 'b')).toEqual({ ok: false, reason: 'too_many' })
    // Joining an emoji already there is still fine.
    expect(await set('😀', 'b')).toEqual({ ok: true, changed: true })
    await agentMessages().updateOne(
      { messageId: 'm' },
      {
        $set: {
          reactions: Array.from({ length: MAX_REACTIONS }, (_, i) => reaction('👍', `u${i}`)),
        },
      },
    )
    expect(await set('👍', 'late')).toEqual({ ok: false, reason: 'too_many' })
  })

  test('moves when the transcript changed, never when it was last written', async () => {
    const written = new Date('2026-12-01T00:00:00Z')
    const conversation = () => agentConversations().findOne({ sessionId: 's' })

    // Last written before transcriptWrittenAt existed: its old change time is kept as the write.
    await agentConversations().insertOne({ sessionId: 's', transcriptUpdatedAt: written } as never)
    await set('👍', 'a')
    expect((await conversation())?.transcriptWrittenAt).toEqual(written)
    expect((await conversation())?.transcriptUpdatedAt?.getTime()).toBeGreaterThan(
      written.getTime(),
    )
    await set('🎉', 'a')
    expect((await conversation())?.transcriptWrittenAt).toEqual(written)
  })

  test('on a message that is not there', async () => {
    expect(
      await setMessageReaction({
        sessionId: 's',
        ownerUserId: 'other',
        messageId: 'm',
        emoji: '👍',
        actor: by('a'),
        action: 'add',
      }),
    ).toEqual({ ok: false, reason: 'not_found' })
  })
})

test('the API lists reactions by emoji, apart from the rating', () => {
  const groups = groupReactions([reaction('👍', 'a'), reaction('🎉', 'b'), reaction('👍', 'c')])

  expect(groups).toEqual([
    { emoji: '👍', by: [by('a'), by('c')] },
    { emoji: '🎉', by: [by('b')] },
  ])
  const message = {
    messageId: 'm',
    role: 'assistant' as const,
    parts: [],
    feedback: { rating: 'down' as const },
    reactions: [reaction('👍', 'a')],
  }

  expect(serializeMessageDoc(message)).toMatchObject({
    feedback: 'down',
    reactions: [{ emoji: '👍' }],
  })
  expect(serializeMessageDoc({ ...message, reactions: [] })).not.toHaveProperty('reactions')
})
