import assert from 'node:assert/strict'
import test from 'node:test'

import { composioConditions } from './composioEvent.ts'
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

// The expanded row lists everything that narrows the Trigger, so one that waits
// for a single organizer or calendar never reads as one that runs on every event.

test('an email Trigger lists its search, labels and senders', () => {
  assert.deepEqual(
    composioConditions(
      {
        event: 'gmail.new_message',
        credentialId: 'c',
        config: { query: 'is:unread', labelIds: 'INBOX' },
      },
      [{ path: 'sender_email', in: ['a@x.com', 'b@x.com'], notIn: ['noreply@x.com'] }],
    ),
    [
      'Only mail matching is:unread',
      'Only mail labeled INBOX',
      'Only from a@x.com, b@x.com',
      'Not from noreply@x.com',
    ],
  )
})

test('a calendar Trigger lists its calendar and organizers, not its lead time', () => {
  assert.deepEqual(
    composioConditions(
      {
        event: 'google-calendar.event_starting_soon',
        credentialId: 'c',
        config: { calendarId: 'team@x.com', minutesBeforeStart: 15 },
      },
      [{ path: 'organizer_email', in: ['boss@x.com'], notIn: ['bot@x.com'] }],
    ),
    [
      'Only events on calendar team@x.com',
      'Only events organized by boss@x.com',
      'Except events organized by bot@x.com',
    ],
  )
})

test('a filter or config field this build does not name still gets a line', () => {
  assert.deepEqual(
    composioConditions(
      { event: 'google-calendar.event_updated', credentialId: 'c', config: { timeMin: '09:00' } },
      [{ path: 'change_type', in: ['moved'], notIn: ['canceled'] }],
    ),
    ['timeMin: 09:00', 'Only when change_type is moved', 'Except when change_type is canceled'],
  )
})

test('a Trigger with nothing narrowing it lists nothing', () => {
  assert.deepEqual(composioConditions({ event: 'gmail.new_message', credentialId: 'c' }, []), [])
  assert.deepEqual(composioConditions(undefined, undefined), [])
  assert.deepEqual(
    composioConditions({ event: 'gmail.new_message', credentialId: 'c', config: { query: '' } }, [
      { path: 'sender_email', in: [] },
    ]),
    [],
  )
})
