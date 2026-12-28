import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import { isEnvelope, openField, sealField } from '../vault/envelope.ts'

import { mockTeamKeys } from './team-keys.test-helper.ts'

const KEY = Buffer.alloc(32, 0x11)
const place = (recordId: string) => ({
  teamId: 'sealed-team',
  kind: 'message' as const,
  recordId,
  field: 'text',
})
const seal = (recordId: string, text: string) => sealField(KEY, 1, place(recordId), text)

const bodies: Record<string, unknown>[] = []
let answer: unknown
let channels: typeof import('./channels.ts')

before(async () => {
  mockTeamKeys()
  mock.module('./http.ts', {
    namedExports: {
      callJson: async (_method: string, _path: string, body: Record<string, unknown>) => {
        bodies.push(body)

        return answer
      },
      teamQuery: (teamId: string) => `?teamId=${teamId}`,
    },
  })
  channels = await import('./channels.ts')
})

beforeEach(() => {
  bodies.length = 0
  answer = {}
})

test('a chat post leaves an encrypted team’s device sealed for that chat', async () => {
  await channels.postChannelMessage('chat-1', 'sealed-team', 'the launch plan', 'm1', undefined, [
    'user-2',
  ])
  const [{ text, ...rest }] = bodies

  assert.ok(isEnvelope(String(text)))
  assert.equal(
    openField(() => KEY, place('chat-1'), String(text)),
    'the launch plan',
  )
  assert.throws(() => openField(() => KEY, place('chat-2'), String(text)))
  assert.deepEqual(rest, { id: 'm1', mentions: ['user-2'] })
})

test('a plaintext team’s post, and a post of a file alone, go as they are', async () => {
  await channels.postChannelMessage('chat-1', 'team', 'hello', 'm1')
  await channels.postChannelMessage('chat-1', 'sealed-team', '', 'm2', 'upload-1')

  assert.deepEqual(bodies, [
    { text: 'hello', id: 'm1' },
    { text: '', id: 'm2', upload: 'upload-1' },
  ])
})

test('mentions open each for its own chat, and a guest chat for itself', async () => {
  answer = {
    mentions: ['chat-1', 'chat-2'].map((channelId) => ({
      channelId,
      text: seal(channelId, `in ${channelId}`),
    })),
  }
  const { mentions } = await channels.listChannelMentions('sealed-team')

  assert.deepEqual(
    mentions.map(({ text }) => text),
    ['in chat-1', 'in chat-2'],
  )
  answer = { messages: [{ text: seal('chat-3', 'seen by the Bot') }] }
  const { messages } = await channels.readBotGuestChat('bot-1', 'chat-3', 'sealed-team')

  assert.equal(messages[0]?.text, 'seen by the Bot')
})
