import assert from 'node:assert/strict'
import { test } from 'node:test'

import { failureCause, reinstallProvider, turnSwitchAgent } from './turnFailureActions.ts'

import type { Tab } from './model.ts'
import type { RuntimeInstance } from '../../../types/runtime.ts'

const failed = (extra: Partial<Tab> = {}) =>
  ({
    sessionId: 's1',
    messages: [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Check the invoices' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'turn-interrupted',
            id: 'r1:interrupted',
            reason: 'error',
            message: 'Out of usage',
            createdAt: '2026-11-10T00:00:00Z',
            cause: 'usage_limit',
          },
        ],
      },
    ],
    ...extra,
  }) as unknown as Tab

test('the latest failure line offers Switch runtime', () => {
  assert.equal(turnSwitchAgent(failed(), () => undefined)?.partId, 'r1:interrupted')
})

test('Switch runtime opens only the composer beside the failure line', () => {
  let opened = 0

  turnSwitchAgent(failed(), () => opened++)?.switchAgent()
  assert.equal(opened, 1)
})

test('with Set up fallback offered, Switch runtime still opens only its own list', () => {
  let opened = 0
  let setUp = 0
  const actions = turnSwitchAgent(
    failed(),
    () => opened++,
    () => setUp++,
  )

  actions?.switchAgent()
  assert.deepEqual([opened, setUp], [1, 0])
  actions?.setUpFallback?.()
  assert.deepEqual([opened, setUp], [1, 1])
})

test('a viewer who cannot move the agent is not offered it', () => {
  assert.equal(
    turnSwitchAgent(failed({ foreign: true }), () => undefined),
    null,
  )
  assert.equal(
    turnSwitchAgent(failed({ readOnly: true }), () => undefined),
    null,
  )
})

test('nothing is offered once the conversation moved past the failure', () => {
  const tab = failed()

  tab.messages.push({ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Hello?' }] } as never)
  assert.equal(
    turnSwitchAgent(tab, () => undefined),
    null,
  )
})

const me = { userId: 'u1', deviceId: 'mac' }
const agent = (provider: string, deviceId = 'mac') =>
  ({ id: `local_u1_${deviceId}`, label: 'Local', provider }) as unknown as RuntimeInstance

test('a broken CLI on this computer is reinstalled from the failure line', () => {
  assert.equal(reinstallProvider('cli', agent('codex'), me), 'codex')
  assert.equal(reinstallProvider('cli', agent('claude-code'), me), 'claude-code')
})

test('only this computer’s Codex or Claude Code, and only a broken CLI, offer Install', () => {
  assert.equal(reinstallProvider('cli', agent('codex', 'other-mac'), me), undefined)
  assert.equal(reinstallProvider('cli', agent('opencode'), me), undefined)
  assert.equal(reinstallProvider('auth', agent('codex'), me), undefined)
  assert.equal(reinstallProvider('cli', agent('codex'), null), undefined)
})

test('a Task moved after its refused turn has no cause left to repair', () => {
  const tab = failed()

  tab.messages[1].createdAt = Date.parse('2026-11-10T00:00:00Z')
  const moved = (at: string) =>
    failed({
      messages: tab.messages,
      timelineEvents: [{ kind: 'runtime_moved', at }] as Tab['timelineEvents'],
    })

  assert.equal(failureCause(tab), 'usage_limit')
  assert.equal(failureCause(moved('2026-11-09T23:59:00Z')), 'usage_limit')
  assert.equal(failureCause(moved('2026-11-10T00:00:01Z')), undefined)
})
