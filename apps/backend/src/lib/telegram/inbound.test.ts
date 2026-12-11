import { describe, expect, test } from 'bun:test'

import { isAddressed } from './inbound'

import type { TgMessage } from './inbound'

const bot = { botId: '42', username: 'Nuphos_Bot' }
const group = (extra: Partial<TgMessage>): TgMessage => ({
  message_id: 10,
  chat: { id: -100, type: 'supergroup' },
  from: { id: 1 },
  text: 'hello',
  ...extra,
})

describe('isAddressed', () => {
  test('a private chat is always for the bot', () => {
    expect(isAddressed(group({ chat: { id: 1, type: 'private' } }), bot)).toBe(true)
  })

  test('plain group chatter is not', () => {
    expect(isAddressed(group({}), bot)).toBe(false)
  })

  test('an @mention is, in any case', () => {
    expect(isAddressed(group({ text: 'hey @nuphos_bot look' }), bot)).toBe(true)
  })

  test('a /command is', () => {
    expect(isAddressed(group({ text: '/status' }), bot)).toBe(true)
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
