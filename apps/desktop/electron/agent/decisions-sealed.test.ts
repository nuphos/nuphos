import assert from 'node:assert/strict'
import { before, beforeEach, mock, test } from 'node:test'

import { openField } from '../vault/envelope.ts'

import { mockTeamKeys } from './team-keys.test-helper.ts'

import type { DecisionAnswer } from './decisions.ts'

const bodies: unknown[] = []
let decisions: typeof import('./decisions.ts')

before(async () => {
  mockTeamKeys()
  mock.module('./http.ts', {
    namedExports: {
      callJson: async (_method: string, _path: string, body: unknown) => {
        bodies.push(body)
      },
      teamQuery: (teamId: string) => `?teamId=${teamId}`,
    },
  })
  decisions = await import('./decisions.ts')
})

beforeEach(() => {
  bodies.length = 0
})

const open = (sessionId: string, value?: string) => {
  assert.match(String(value), /^e2e1\./)

  return openField(
    () => Buffer.alloc(32, 0x11),
    { teamId: 'sealed-team', kind: 'message', recordId: sessionId, field: 'text' },
    String(value),
  )
}

test('typed words leave an encrypted team’s device sealed for the asker, and so do picked options', async () => {
  await decisions.answerDecision('asker', 'q1', 'sealed-team', {
    text: 'neither, wait',
    answeredIn: 'inbox',
  })
  await decisions.answerDecision('asker', 'q2', 'sealed-team', {
    questions: [{ choices: ['us-east', 'eu-west'] }, { choices: ['blue'], text: 'but darker' }],
  })
  await decisions.resolveDecision('asker', 'q3', 'sealed-team', 'dismissed', 'not this sprint')
  const [typed, several, dismissed] = bodies as [
    DecisionAnswer,
    DecisionAnswer,
    { resolution: string; reason: string },
  ]

  assert.equal(open('asker', typed.text), 'neither, wait')
  assert.throws(() => open('elsewhere', typed.text))
  assert.equal(typed.answeredIn, 'inbox')
  assert.deepEqual(
    several.questions?.map(({ text, ...rest }) => [open('asker', text), rest]),
    [
      ['us-east, eu-west', {}],
      ['but darker', {}],
    ],
  )
  assert.equal(open('asker', dismissed.reason), 'not this sprint')
})

test('a plaintext team’s answer, one of the server’s own options and a bare dismissal go as they are', async () => {
  await decisions.answerDecision('asker', 'q1', 'team', { choices: ['us-east'], text: 'hello' })
  await decisions.answerDecision('asker', 'q2', 'sealed-team', { choices: ["I'm done"] })
  await decisions.resolveDecision('asker', 'q3', 'sealed-team', 'dismissed')

  assert.deepEqual(bodies, [
    { choices: ['us-east'], text: 'hello' },
    { choices: ["I'm done"] },
    { resolution: 'dismissed' },
  ])
})
