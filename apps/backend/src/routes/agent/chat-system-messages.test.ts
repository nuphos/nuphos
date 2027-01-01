import { expect, test } from 'bun:test'

import { buildApprovalRules, buildTurnRulesMessage } from './chat-system-messages'

test("todos are the agent's notebook, with no rule for what counts as a request", () => {
  const rules = buildTurnRulesMessage()

  expect(rules).toContain('cross off a note you no longer need to remember.')
  expect(rules).not.toContain('add every piece of work a person asks of you')
  expect(rules).not.toContain('trigger fires, agent or system messages and standing preferences')
  expect(rules).not.toContain('make sure it is in todos.')
  expect(rules).not.toContain('tidy it as a turn ends')
})

test('a language switch also reaches the questions already in the Inbox', () => {
  expect(buildTurnRulesMessage()).toMatch(
    /asks to switch to another language.*still-open Inbox questions.*`update_user_decision`/u,
  )
})

test('turn rules use team-wide approval and neutral Chinese script guidance', () => {
  const rules = `${buildApprovalRules(false)}\n\n${buildTurnRulesMessage()}`

  expect(rules).toContain('## Approval before risky changes')
  expect(rules).toContain('call `request_user_decision` with category `approval`')
  expect(rules).not.toContain('## Approval before risky cloud changes')
  expect(rules).not.toContain('Chinese DevOps training text')
})
