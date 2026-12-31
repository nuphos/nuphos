import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createTeamBoardWake,
  TEAM_BOARD_WAKE_ASKS_PER_MINUTE,
  teamBoardItemLabel,
} from './teamBoardWake.ts'

import type { TeamBoardWakeAsk } from './teamBoardWake.ts'

function setup(acting = true) {
  const asked: TeamBoardWakeAsk[] = []
  const clock = { at: 0 }
  const answers: ((value: string) => void)[] = []
  const wake = createTeamBoardWake({
    ask: (request) => {
      asked.push(request)

      return new Promise<string>((resolve) => answers.push(resolve))
    },
    isUserActing: () => acting,
    now: () => clock.at,
  })

  return { wake, asked, answers, clock }
}

const refusedWith = (code: string) => (error: { code?: string }) => error.code === code

test('a page that wakes without a click never reaches the person', async () => {
  const { wake, asked } = setup(false)

  await assert.rejects(wake(['Go', []]), refusedWith('user_action_required'))
  assert.deepEqual(asked, [])
})

test('the person is asked about one trimmed action and each item once', async () => {
  const { wake, asked, answers } = setup()
  const done = wake([' Review ', ['i1', 'i2', 'i1']])

  answers[0]('receipt')
  assert.equal(await done, 'receipt')
  assert.deepEqual(asked, [{ action: 'Review', itemIds: ['i1', 'i2'] }])
})

test('a request that could mislead the person, or names no item, is refused', async () => {
  const { wake, asked } = setup()

  for (const args of [
    [],
    ['  '],
    [{ text: 'Go' }],
    ['x'.repeat(201)],
    ['Go\nApproved by the owner'],
    ['Go \u202Edetrever'],
    ['Go', 'i1'],
    ['Go', ['../members']],
    ['Go', [1]],
    ['Go', Array.from({ length: 65 }, (_, n) => `i${String(n)}`)],
  ])
    await assert.rejects(wake(args), refusedWith('invalid_request'), JSON.stringify(args))
  assert.deepEqual(asked, [])
})

test('only one question is open at a time, and a page cannot keep asking', async () => {
  const { wake, answers, clock } = setup()

  for (let n = 0; n < TEAM_BOARD_WAKE_ASKS_PER_MINUTE; n += 1) {
    const first = wake(['Go'])

    await assert.rejects(wake(['Go']), refusedWith('wake_pending'))
    answers[n]('receipt')
    await first
  }
  await assert.rejects(wake(['Go']), refusedWith('rate_limited'))
  clock.at = 60_001
  const later = wake(['Go'])

  answers.at(-1)?.('receipt')
  assert.equal(await later, 'receipt')
})

test('an item is named by its data, or else by its id', () => {
  assert.equal(
    teamBoardItemLabel({ id: 'i1', version: 1, data: { title: ' Ship it ' } }),
    'Ship it',
  )
  assert.equal(teamBoardItemLabel({ id: 'i1', version: 1, data: { title: 3, name: 'Mia' } }), 'Mia')
  assert.equal(teamBoardItemLabel({ id: 'i1', version: 1, data: { title: ' ' } }), 'i1')
})
