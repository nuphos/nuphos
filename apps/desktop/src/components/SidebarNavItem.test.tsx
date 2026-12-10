import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { SidebarNavItem } from './SidebarNavItem'

import type { RowDot } from '../lib/subAgentState'

const row = (dot: RowDot) =>
  renderToStaticMarkup(
    createElement(SidebarNavItem, {
      label: 'Acme Review Bot',
      active: false,
      onClick: () => {},
      dot,
    }),
  )

test('a Bots or Tasks row never paints the attention red, waiting or unread', () => {
  for (const dot of ['waiting', 'unread'] as const) {
    const html = row(dot)

    assert.doesNotMatch(html, /status-attention|status-danger|\bred\b/)
    assert.match(html, /\bbg-action-primary\b/)
  }
})

test('a waiting row still announces that it needs the person', () => {
  assert.match(row('waiting'), /aria-label="Needs your input"/)
})
