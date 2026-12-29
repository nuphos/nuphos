import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ConnectedSummary } from './CatalogConnector'
import type { IntegrationPlatformRow } from './team-home-bind'
import type { CatalogItem } from '../addIntegrationCatalog'
import type { ReactNode } from 'react'

// A tooltip opens on hover, after a delay; here what it would say is beside what it explains.
mock.module('../../components/ui/tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) =>
    createElement('span', null, createElement('i', null, content), children),
}))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { createRoot } = await import('react-dom/client')
const { CatalogConnector } = await import('./CatalogConnector')
const { summarizeConnection } = await import('./connection-summary')

const item = { key: 'sentry', name: 'Sentry', description: 'Errors' } as unknown as CatalogItem

// The subtitle names who shares the connection, so the dot is all that tells these two apart.
test('a connector that shows who shares it still says why it needs attention', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const row = async (connectedSummary: ConnectedSummary) => {
    await act(() =>
      root.render(
        createElement(CatalogConnector, {
          item,
          installed: [],
          connectedSummary,
          sharingSummary: 'Shared by Ada',
          onAdd: () => undefined,
          onOpen: () => undefined,
        }),
      ),
    )

    return {
      tooltip: container.querySelector('i')?.textContent,
      button: container.querySelector('button')?.getAttribute('aria-label'),
      dot: /bg-[a-z-]+/.exec(container.querySelector('i + span')?.className ?? '')?.[0],
    }
  }

  try {
    assert.deepEqual(
      await row({
        text: 'acme · Reconnect required',
        attention: true,
        reason: 'Reconnect required',
      }),
      {
        tooltip: 'Reconnect required',
        button: 'Open Sentry, Reconnect required',
        dot: 'bg-status-attention',
      },
    )
    assert.deepEqual(
      await row({
        text: 'Monthly limit reached · Resets Jan 1',
        attention: true,
        limitReached: true,
        reason: 'Monthly limit reached',
      }),
      {
        tooltip: 'Monthly limit reached',
        button: 'Open Sentry, Monthly limit reached',
        dot: 'bg-status-danger',
      },
    )
    assert.deepEqual(await row({ text: 'acme', attention: false }), {
      tooltip: 'Connected',
      button: 'Open Sentry',
      dot: 'bg-success',
    })
  } finally {
    await act(() => root.unmount())
  }
})

test('several connections name each reason once', () => {
  const rows = ['Reconnect required', undefined, 'API key rejected', 'Reconnect required'].map(
    (attention, index) => ({ key: String(index), provider: 'sentry', account: 'acme', attention }),
  ) as unknown as IntegrationPlatformRow[]
  const summary = summarizeConnection(item, rows, [])

  assert.equal(summary?.text, '3 of 4 connections need attention')
  assert.equal(summary?.reason, 'Reconnect required · API key rejected')
  assert.equal(summarizeConnection(item, rows.slice(1, 2), [])?.reason, undefined)
})
