import { expect, test } from 'bun:test'

import { buildTurnRulesMessage } from './chat-system-messages'

test('every user request is a to-do, and one left waiting on the person is checked at turn end', () => {
  const rules = buildTurnRulesMessage()

  expect(rules).toContain('add every piece of work a person asks of you to it first;')
  expect(rules).toContain('trigger fires, agent or system messages and standing preferences')
  expect(rules).not.toContain('unless it is a simple topic you can finish within this turn')
  expect(rules).toContain(
    'Before ending a turn that leaves a request from the user waiting on the person (their login, information, or approval), make sure it is in todos.',
  )
  expect(rules).not.toContain('tidy it as a turn ends')
})
