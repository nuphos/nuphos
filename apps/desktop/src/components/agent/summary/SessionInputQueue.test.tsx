import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { SessionInputQueue } from './SessionInputQueue'

import type { SessionInputRequest } from './sessionInputRequests'

function request(id: string, question: string, snoozedUntil?: string): SessionInputRequest {
  return {
    sessionId: `session-${id}`,
    teamId: 'team',
    title: `Task ${id}`,
    firstMessage: '',
    messageCount: 1,
    createdAt: '2026-10-27T00:00:00Z',
    lastActiveAt: '2026-10-27T00:00:00Z',
    inputRequest: {
      id: `question-${id}`,
      category: 'preference',
      question,
      askedAt: '2026-10-27T01:00:00Z',
      status: 'open',
      snoozedUntil,
    },
  }
}

const render = (requests: SessionInputRequest[], loaded = true) =>
  renderToStaticMarkup(
    <SessionInputQueue requests={requests} failed={false} loaded={loaded} onSelect={() => {}} />,
  )

test('a question snoozed to a time still to come leaves the list and the count', () => {
  const markup = render([
    request('a', 'Which layout?'),
    request('b', 'Ship on Friday?', '2999-01-01T09:00:00Z'),
  ])

  assert.match(markup, /Needs your input · 1/)
  assert.match(markup, /Which layout\?/)
  assert.doesNotMatch(markup, /Ship on Friday\?/)
})

test('with every question snoozed the section reads as empty', () => {
  const markup = render([request('b', 'Ship on Friday?', '2999-01-01T09:00:00Z')])

  assert.doesNotMatch(markup, /Needs your input ·/)
  assert.match(markup, /No questions waiting for you\./)
  assert.doesNotMatch(markup, /Ship on Friday\?/)
})

test('a question whose snooze time has passed is listed again', () => {
  const markup = render([request('c', 'Rename the Bot?', '2026-01-01T09:00:00Z')])

  assert.match(markup, /Needs your input · 1/)
  assert.match(markup, /Rename the Bot\?/)
})

test('only snoozed questions listed while loading still shows the loading line', () => {
  const markup = render([request('b', 'Ship on Friday?', '2999-01-01T09:00:00Z')], false)

  assert.match(markup, /Checking for questions\.\.\./)
})
