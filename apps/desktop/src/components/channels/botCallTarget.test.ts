import assert from 'node:assert/strict'
import { test } from 'node:test'

import { botCallTarget } from './botCallTarget.ts'

import type { ChannelAgent, ChannelFace } from '../../api/agent-types.ts'

const face: ChannelFace = {
  id: 'bot-1',
  name: 'Ops helper',
  agent: { avatar: '03', avatarBackground: 'sky', provider: 'claude' },
}

const agent = (over: Partial<ChannelAgent> = {}): ChannelAgent => ({
  sessionId: 'bot-1',
  title: 'Ops helper',
  ownerId: 'user-1',
  avatar: '03',
  provider: 'claude',
  presence: { state: 'online' },
  ...over,
})

test('builds a live voice target for an owned 1:1 Bot chat', () => {
  const target = botCallTarget({
    teamId: 'team-1',
    channelId: 'chat-1',
    bot: 'bot-1',
    title: 'Ops helper',
    detail: { readOnly: false, questionsBotId: 'bot-1' },
    chat: { faces: [face] },
    agents: [agent()],
    botOwned: true,
  })

  assert.deepEqual(target, {
    teamId: 'team-1',
    sessionId: 'chat-1',
    name: 'Ops helper',
    bot: { botId: 'bot-1', questionsSessionId: 'bot-1', face },
  })
})

test("builds a target for a colleague's online public Bot without owner questions", () => {
  const target = botCallTarget({
    teamId: 'team-1',
    channelId: 'chat-2',
    bot: 'bot-1',
    title: 'Ops helper',
    detail: { readOnly: false },
    chat: { faces: [face] },
    agents: [agent({ ownerId: 'user-2' })],
    botOwned: false,
  })

  assert.deepEqual(target, {
    teamId: 'team-1',
    sessionId: 'chat-2',
    name: 'Ops helper',
    bot: { botId: 'bot-1', face },
  })
})

test('marks an offline Bot disabled with its offline tooltip', () => {
  const byPresence = botCallTarget({
    teamId: 'team-1',
    channelId: 'chat-1',
    bot: 'bot-1',
    title: 'Ops helper',
    detail: { readOnly: false },
    chat: { faces: [face] },
    agents: [agent({ presence: { state: 'offline', reason: 'computer_offline' } })],
    botOwned: false,
  })

  assert.equal(byPresence?.disabledReason, 'Ops helper is offline')

  const byRuntime = botCallTarget({
    teamId: 'team-1',
    channelId: 'chat-1',
    bot: 'bot-1',
    title: 'Ops helper',
    detail: { readOnly: false },
    chat: { faces: [face] },
    agents: [agent({ presence: undefined })],
    botOwned: true,
    runtimeControl: {
      value: { id: 'local_1', label: 'Studio', provider: 'claude' },
      options: [
        {
          id: 'local_1',
          label: 'Studio',
          provider: 'claude',
          local: {
            deviceId: 'dev-1',
            deviceLabel: 'Studio',
            online: false,
          },
        },
      ],
    },
  })

  assert.equal(byRuntime?.disabledReason, 'Ops helper is offline')

  // Signed-out runtime uses the runtime's own block reason rather than claiming offline.
  const signedOut = botCallTarget({
    teamId: 'team-1',
    channelId: 'chat-1',
    bot: 'bot-1',
    title: 'Ops helper',
    detail: { readOnly: false },
    chat: { faces: [face] },
    agents: [agent({ presence: undefined })],
    botOwned: true,
    runtimeControl: {
      value: { id: 'local_1', label: 'Studio', provider: 'claude' },
      options: [
        {
          id: 'local_1',
          label: 'Studio',
          provider: 'claude',
          local: {
            deviceId: 'dev-1',
            deviceLabel: 'Studio',
            online: true,
            signedIn: false,
          },
        },
      ],
    },
  })

  assert.equal(signedOut?.disabledReason, 'The runtime needs to sign in')
})

test('omits the call target for group chats, loading chats and read-only chats', () => {
  const base = {
    teamId: 'team-1',
    channelId: 'chat-1',
    title: 'Ops group',
    chat: { faces: [face] },
    agents: [agent()],
    botOwned: true,
  }

  assert.equal(botCallTarget({ ...base, bot: undefined, detail: { readOnly: false } }), undefined)
  assert.equal(botCallTarget({ ...base, bot: 'bot-1', detail: null }), undefined)
  assert.equal(botCallTarget({ ...base, bot: 'bot-1', detail: { readOnly: true } }), undefined)
})
