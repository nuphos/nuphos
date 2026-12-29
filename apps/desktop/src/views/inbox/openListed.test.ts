import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

// #3310: the Inbox opened a Bot's own session, as a Task, and left the sidebar on the Inbox.
mock.module('../../components/channels/botChannel.ts', {
  namedExports: {
    openBotChannel: (_teamId: string, botId: string, open: (key: string) => void) =>
      open(`agent-session:chat-of-${botId}`),
  },
})

// Where a chat is told to open, without drawing one.
const jumps: unknown[] = []

mock.module('../../components/channels/postJump.ts', {
  namedExports: { openChannelAtPost: (...jump: unknown[]) => jumps.push(jump) },
})

const { openListed, openMention } = await import('./openListed.ts')
const { setSidebarMode, sidebarMode } = await import('../../components/sidebar/sidebarModeStore.ts')

const opened = (listed: Parameters<typeof openListed>[1]) => {
  const ids: string[] = []

  setSidebarMode('team', 2)
  openListed('team', listed, (id) => ids.push(id))

  return { ids, page: sidebarMode('team', 2) }
}

test('a Bot opens by its chat, with Bots in the sidebar', () => {
  assert.deepEqual(opened({ sessionId: 'bot', avatar: 'fox' }), { ids: ['chat-of-bot'], page: 0 })
})

test('a Task opens as itself, with Tasks in the sidebar', () => {
  assert.deepEqual(opened({ sessionId: 'task' }), { ids: ['task'], page: 1 })
})

test('a chat opens as itself, with Bots in the sidebar', () => {
  assert.deepEqual(opened({ sessionId: 'chat', kind: 'channel' }), { ids: ['chat'], page: 0 })
})

test('a mention in a chat opens it at the message, with a reply started when asked', () => {
  const mention = { channelId: 'chat', kind: 'channel', messageId: 'm1' } as const
  const ids: unknown[] = []
  const open = (id: string, locate?: object) => ids.push([id, locate])

  setSidebarMode('team', 2)
  openMention('team', mention, open)
  openMention('team', mention, open, { reply: true })
  assert.deepEqual(jumps.splice(0), [
    ['chat', 'm1', { reply: undefined }],
    ['chat', 'm1', { reply: true }],
  ])
  assert.deepEqual(ids, [
    ['chat', undefined],
    ['chat', undefined],
  ])
  assert.equal(sidebarMode('team', 2), 0)
})

test('a mention in a shared Bot or Task opens that conversation itself, at the message', () => {
  const ids: unknown[] = []
  const page = (avatar?: string) => {
    openMention(
      'team',
      { channelId: 'shared', kind: 'agent', messageId: 'm2' },
      (id, locate) => ids.push([id, locate]),
      { avatar },
    )

    return sidebarMode('team', 2)
  }

  assert.equal(page('fox'), 0)
  assert.equal(page(), 1)
  assert.deepEqual(ids, [
    ['shared', { messageId: 'm2' }],
    ['shared', { messageId: 'm2' }],
  ])
  assert.deepEqual(jumps, [])
})
