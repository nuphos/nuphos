import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import { BOT_INSTRUCTIONS_LIMIT } from '../../../backend/src/lib/agent/bot-persona.ts'
import { NAME, UNREADABLE, openField } from '../vault/envelope.ts'

import { mockTeamKeys } from './team-keys.test-helper.ts'

const KEY = Buffer.alloc(32, 0x11)
const TEAM = 'sealed-team'
const asked: [string, unknown][] = []
let bots: typeof import('./conversation-title.ts')

before(async () => {
  mockTeamKeys()
  mock.module('./http.ts', {
    namedExports: {
      callJson: async (_method: string, path: string, body: unknown) => {
        asked.push([path, body])

        return body
      },
      teamQuery: (teamId: string) => `?teamId=${teamId}`,
    },
  })
  bots = await import('./conversation-title.ts')
})
beforeEach(() => {
  asked.length = 0
})

test('a Bot’s instructions leave an encrypted team’s device sealed, and empty ones clear them', async () => {
  const at = { teamId: TEAM, kind: 'message', recordId: NAME, field: 'text' } as const

  await bots.setBotInstructions('bot-1', 'Be brief.', TEAM)
  await bots.setBotInstructions('bot-1', '', TEAM)
  await bots.setBotInstructions('bot-1', 'Be brief.', 'plain-team')
  const [sealed, empty, plain] = asked.map(
    ([, body]) => (body as { instructions: string }).instructions,
  )

  assert.match(sealed!, /^sealed-for:name:/)
  assert.equal(
    openField(() => KEY, at, sealed!.slice('sealed-for:name:'.length)),
    'Be brief.',
  )
  assert.deepEqual([empty, plain], ['', 'Be brief.'])
})

test('instructions this device could not read are not saved back, and new ones are', async () => {
  const shown = `${UNREADABLE} This device does not hold the team key yet.`

  await assert.rejects(
    bots.setBotInstructions('bot-1', `${shown}\n\nBe brief.`, TEAM),
    /can’t be read on this device/,
  )
  assert.deepEqual(asked, [])
  await bots.setBotInstructions('bot-1', 'Be brief.', TEAM)
  await bots.setBotInstructions('bot-1', shown, 'plain-team')
  assert.equal(asked.length, 2)
})

test('a personality is resolved on an encrypted team’s device, and by the backend elsewhere', async () => {
  const { current, overBy } = await bots.resolveBotPersona('Be brief.', undefined, TEAM)

  assert.equal(current, null)
  assert.deepEqual(new Set(Object.values(overBy!)), new Set([0]))
  const coach = await bots.resolveBotPersona('Be brief.', 'coach', TEAM)

  assert.match(coach.instructions!, /^Be brief\.\n\nPersonality .*:\nYour voice \(encouraging/)
  assert.equal(
    (await bots.resolveBotPersona(coach.instructions!, undefined, TEAM)).current,
    'coach',
  )
  const long = 'x'.repeat(BOT_INSTRUCTIONS_LIMIT)

  assert.ok((await bots.resolveBotPersona(long, undefined, TEAM)).overBy!.coach! > 0)
  await assert.rejects(bots.resolveBotPersona(long, 'coach', TEAM), /too long/)
  assert.deepEqual(asked, [])

  const body = { instructions: 'Be brief.', persona: 'coach', teamId: 'plain-team' }

  await bots.resolveBotPersona(body.instructions, body.persona, body.teamId)
  assert.deepEqual(asked, [['/agent/bot-persona', body]])
})
