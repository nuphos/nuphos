import { expect, mock, test } from 'bun:test'

const calls: string[] = []

mock.module('../../api', () => ({
  api: {
    agentRemoveConversationParticipant: async (sessionId: string, _team: string, id: string) =>
      calls.push(`remove ${sessionId} ${id}`),
  },
}))
mock.module('../../lib/chatArchiveEvents', () => ({ announceChatArchived: () => null }))
mock.module('../../lib/sessionHistory', () => ({
  forgetSessionVisits: (user: string, team: string, ids: string[]) =>
    calls.push(`forget ${user} ${team} ${ids.join(',')}`),
}))
const { leaveSession } = await import('./channelPeople')

test('leaving a chat takes it out of your recent chats, which would only be refused now', async () => {
  await leaveSession('s1', 't1', 'u1')

  expect(calls).toEqual(['remove s1 u1', 'forget u1 t1 s1'])
})

test('a teammate’s public Bot is offered with its owner, and a private one never is', async () => {
  const { teammateBots } = await import('./channelPeople')
  const member = (id: string, bots: { sessionId: string; public: boolean }[]) => ({
    id,
    name: id === 'me' ? 'Me' : 'Yuanlin',
    email: `${id}@example.com`,
    avatarURL: '',
    bots: bots.map((bot) => ({ ...bot, name: bot.sessionId, avatar: '01' })),
  })
  const directory = [
    member('me', [{ sessionId: 'mine', public: true }]),
    member('yuanlin', [
      { sessionId: 'sre', public: true },
      { sessionId: 'mail', public: false },
      { sessionId: 'joined', public: true },
    ]),
  ]
  const joined = [{ sessionId: 'joined' }] as Parameters<typeof teammateBots>[2]

  expect(teammateBots(directory, 'me', joined).map(({ id, name }) => [id, name])).toEqual([
    ['sre', 'sre · Yuanlin'],
  ])
  expect(teammateBots(undefined, 'me', [])).toEqual([])
})
