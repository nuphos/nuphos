import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import { useConversationTurn } from '@/lib/test/doubles/conversation-turn'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'

let encryption: 'on' | 'off' = 'on'
const left: string[] = []
let turns = 0

useDb({
  db: (() => ({
    collection: (name: string) => ({
      findOne: async () =>
        name === 'teams'
          ? { encryption: { state: encryption } }
          : {
              sessionId: 's',
              userId: 'u',
              teamId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
              meeting: { botId: 'bot-1', botName: 'Nuphos' },
            },
    }),
  })) as unknown as typeof dbActual.db,
})
useIdentity({ getTeamMembership: async () => ({ role: 'member' }) as never })
useConversationTurn({
  startConversationTurn: async () => {
    turns++

    return { status: 'started' as const, run: Promise.resolve(undefined) }
  },
})
const recall = await import('./recall')

const leave = spyOn(recall, 'leaveMeeting').mockImplementation(async (botId) => {
  left.push(botId)
})

afterAll(() => leave.mockRestore())

const { handleRecallEvent } = await import('./meetings')

const said = {
  event: 'transcript.data',
  data: { data: { words: [{ text: 'fictional' }] }, bot: { id: 'bot-1' } },
}

beforeEach(() => {
  left.length = 0
  turns = 0
})

test('an encrypted team hears nothing from a call, and the bot leaves it', async () => {
  encryption = 'on'
  await handleRecallEvent('d1', said)

  expect(turns).toBe(0)
  expect(left).toEqual(['bot-1'])
})

test('a team without encryption hears the call as before', async () => {
  encryption = 'off'
  await handleRecallEvent('d2', said)

  expect(turns).toBe(1)
  expect(left).toEqual([])
})
