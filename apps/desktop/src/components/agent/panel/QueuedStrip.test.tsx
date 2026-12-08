import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'

import { QueuedStrip } from './QueuedStrip'

const strip = (items: { id: string; text: string; filePaths: string[] }[]) =>
  renderToStaticMarkup(
    <QueuedStrip
      items={items}
      approval={{ status: 'pending', text: 'Out of usage. These run when usage resets.' }}
      onRemove={() => {}}
      onMoveUp={() => {}}
      onSteer={() => {}}
    />,
  )

// #5355: a Task whose held turns came from an agent or a Trigger has none of this person's
// messages to list, and still says why it waits.
test('a usage hold shows its status line when none of the held messages are mine', () => {
  const markup = strip([])

  assert.match(markup, /Out of usage\. These run when usage resets\./)
  assert.doesNotMatch(markup, /Queued messages/)
})

test('the strip lists my held messages under its status line', () => {
  const markup = strip([{ id: 'q1', text: 'Check the deploy', filePaths: [] }])

  assert.match(markup, /Queued messages/)
  assert.match(markup, /Out of usage/)
  assert.match(markup, /Check the deploy/)
})

test('nothing renders with no messages and no status', () => {
  assert.equal(
    renderToStaticMarkup(
      <QueuedStrip items={[]} onRemove={() => {}} onMoveUp={() => {}} onSteer={() => {}} />,
    ),
    '',
  )
})

test('every message but the first can move up', () => {
  const markup = strip([
    { id: 'q1', text: 'Check the deploy', filePaths: [] },
    { id: 'q2', text: 'Then the logs', filePaths: [] },
    { id: 'q3', text: 'Then the alerts', filePaths: [] },
  ])

  assert.equal(markup.match(/aria-label="Move up"/g)?.length, 2)
  assert.ok(markup.indexOf('Move up') > markup.indexOf('Check the deploy'))
})

test('a message that was not sent shows why and offers Retry instead of steering', () => {
  const markup = renderToStaticMarkup(
    <QueuedStrip
      items={[{ id: 'q1', text: 'Check the deploy', filePaths: [], failed: 'Runtime offline' }]}
      onRemove={() => {}}
      onSteer={() => {}}
      onRetry={() => {}}
    />,
  )

  assert.match(markup, /Your message was not sent: Runtime offline/)
  assert.match(markup, /aria-label="Retry"/)
  assert.doesNotMatch(markup, /Send into the running turn/)
})
