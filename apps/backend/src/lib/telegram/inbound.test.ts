import { describe, expect, test } from 'bun:test'

import { isAddressed, pickMapping } from './inbound'

import type { TgMessage } from './inbound'

const bot = { botId: '42', username: 'Nuphos_Bot' }
const group = (extra: Partial<TgMessage>): TgMessage => ({
  message_id: 10,
  chat: { id: -100, type: 'supergroup' },
  from: { id: 1 },
  text: 'hello',
  ...extra,
})

const mention = (text: string, word: string) => ({
  text,
  entities: [{ type: 'mention', offset: text.indexOf(word), length: word.length }],
})
const command = (text: string) => ({
  text,
  entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0]!.length }],
})

describe('isAddressed', () => {
  test('a private chat is not woken: only a group is connected', () => {
    expect(isAddressed(group({ chat: { id: 1, type: 'private' } }), bot)).toBe(false)
  })

  test('plain group chatter is not', () => {
    expect(isAddressed(group({}), bot)).toBe(false)
  })

  test('an @mention is, in any case, but not another bot sharing the prefix', () => {
    expect(isAddressed(group(mention('hey @nuphos_bot look', '@nuphos_bot')), bot)).toBe(true)
    expect(isAddressed(group(mention('hey @Nuphos_Bot_two look', '@Nuphos_Bot_two')), bot)).toBe(
      false,
    )
  })

  test('text that only looks like a mention, with no entity, is not', () => {
    expect(isAddressed(group({ text: 'hey @nuphos_bot look' }), bot)).toBe(false)
  })

  test('a /command is, unless it is aimed at another bot', () => {
    expect(isAddressed(group(command('/status')), bot)).toBe(true)
    expect(isAddressed(group(command('/status@nuphos_bot now')), bot)).toBe(true)
    expect(isAddressed(group(command('/start@other_bot')), bot)).toBe(false)
  })

  test('a reply to the bot is, a reply to someone else is not', () => {
    expect(isAddressed(group({ reply_to_message: { message_id: 3, from: { id: 42 } } }), bot)).toBe(
      true,
    )
    expect(isAddressed(group({ reply_to_message: { message_id: 3, from: { id: 9 } } }), bot)).toBe(
      false,
    )
  })

  test('a topic root made by the bot is not a reply to it', () => {
    const message = group({
      is_topic_message: true,
      message_thread_id: 3,
      reply_to_message: { message_id: 3, from: { id: 42 } },
    })

    expect(isAddressed(message, bot)).toBe(false)
  })
})

describe('pickMapping', () => {
  const row = (externalChatId?: string) =>
    ({ botId: '42', chatId: '-100', threadId: 0, externalChatId }) as never
  const whole = row('whole')

  test('an unconnected topic row falls back to the connected whole chat', async () => {
    const topic = { ...(row() as object), threadId: 5 } as never

    expect(await pickMapping(topic, 5, () => Promise.resolve(whole))).toBe(whole)
  })

  test('a connected topic wins over the whole chat', async () => {
    const topic = { ...(row('topic') as object), threadId: 5 } as never

    expect(await pickMapping(topic, 5, () => Promise.resolve(whole))).toBe(topic)
  })

  test('without a topic the chat row is used as is', async () => {
    expect(await pickMapping(whole, 0, () => Promise.reject(new Error('unused')))).toBe(whole)
  })
})
