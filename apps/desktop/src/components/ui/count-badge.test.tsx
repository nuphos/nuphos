import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { CountBadge } from './count-badge'

test('a count calls attention and a large count keeps its accessible label', () => {
  const html = renderToStaticMarkup(
    createElement(CountBadge, { count: 120, label: '120 questions need your answer' }),
  )

  assert.match(html, /\bbg-status-attention\b/)
  assert.match(html, /aria-label="120 questions need your answer"/)
  assert.match(html, />99\+<\/span>/)
})
