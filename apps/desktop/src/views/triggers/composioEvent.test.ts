import assert from 'node:assert/strict'
import test from 'node:test'

import { scheduleSummary } from './cron.ts'

// An email or calendar Trigger has no schedule and no webhook URL: it says
// which account event wakes it, and never borrows the webhook's text.

const summary = (event: string, config?: { minutesBeforeStart?: number }) =>
  scheduleSummary({ triggerType: 'composio', composio: { event, credentialId: 'c', config } })

test('an email Trigger says it runs on new mail', () => {
  assert.equal(summary('gmail.new_message'), 'Runs when a new email arrives')
})

test('a starting-soon Trigger names its lead time when it has one', () => {
  assert.equal(
    summary('google-calendar.event_starting_soon', { minutesBeforeStart: 15 }),
    'Runs 15 min before a calendar event starts',
  )
  assert.equal(
    summary('google-calendar.event_starting_soon'),
    'Runs when a calendar event is about to start',
  )
})

test('calendar change Triggers name their change', () => {
  assert.equal(summary('google-calendar.event_created'), 'Runs when a calendar event is created')
  assert.equal(summary('google-calendar.event_updated'), 'Runs when a calendar event changes')
  assert.equal(summary('google-calendar.event_canceled'), 'Runs when a calendar event is canceled')
})

test('an event this build does not know still reads as an account event', () => {
  assert.equal(summary('slack.new_message'), 'Runs when its connected account has an event')
  assert.equal(
    scheduleSummary({ triggerType: 'composio' }),
    'Runs when its connected account has an event',
  )
})
