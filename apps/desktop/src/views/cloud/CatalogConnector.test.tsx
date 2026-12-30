import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import * as i18n from '../../i18n'
import { englishText, fillText } from '../../i18n/languages'

import type { ConnectedSummary } from './CatalogConnector'
import type { IntegrationPlatformRow } from './team-home-bind'
import type { Messages } from '../../i18n'
import type { ManagedConnectorView } from '../../types'
import type { CatalogItem } from '../addIntegrationCatalog'
import type { ReactNode } from 'react'

// A tooltip opens on hover, after a delay; here what it would say is beside what it explains.
mock.module('../../components/ui/tooltip', () => ({
  Tooltip: ({ content, children }: { content: ReactNode; children: ReactNode }) =>
    createElement('span', null, createElement('i', null, content), children),
}))

// The app reads its language once at startup; here a test can change it.
let messages: Messages = {}

mock.module('../../i18n', () => ({
  ...i18n,
  t: (text: string, vars?: Record<string, string | number>) =>
    fillText(messages[text] ?? englishText(text), vars),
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
const { managedCatalogProps } = await import('../../lib/managedConnectorFormat')

const item = { key: 'sentry', name: 'Sentry', description: 'Errors' } as unknown as CatalogItem

// A tooltip needs a pointer, so the row itself has to say the reason too.
test('a connector that shows who shares it still says why it needs attention', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const row = async (connectedSummary: ConnectedSummary, sharingSummary?: string) => {
    await act(() =>
      root.render(
        createElement(CatalogConnector, {
          item,
          installed: [],
          connectedSummary,
          sharingSummary,
          onAdd: () => undefined,
          onOpen: () => undefined,
        }),
      ),
    )

    return {
      tooltip: container.querySelector('i')?.textContent,
      button: container.querySelector('button')?.getAttribute('aria-label'),
      says: container.querySelector('.sr-only + *')?.textContent,
      dot: /bg-[a-z-]+/.exec(container.querySelector('i + span')?.className ?? '')?.[0],
    }
  }

  try {
    assert.deepEqual(
      await row(
        { text: 'acme · Reconnect required', attention: true, reason: 'Reconnect required' },
        'Shared by Ada',
      ),
      {
        tooltip: 'Reconnect required',
        button: 'Open Sentry, Reconnect required',
        says: 'Reconnect required · Shared by Ada',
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
        says: 'Monthly limit reached · Resets Jan 1',
        dot: 'bg-status-danger',
      },
    )
    const several = await row({
      text: '2 of 3 connections need attention',
      attention: true,
      reason: 'Reconnect required · API key rejected',
    })

    assert.equal(
      several.says,
      'Reconnect required · API key rejected · 2 of 3 connections need attention',
    )
    assert.deepEqual(await row({ text: 'acme', attention: false }, 'Shared by Ada'), {
      tooltip: 'Connected',
      button: 'Open Sentry',
      says: 'Shared by Ada',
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

// The reason and the longer text are separate translations, so only their wording keeps them together.
test('an included connector at its monthly limit says so once in every language', async () => {
  const resetsAt = '2027-01-01T00:00:00.000Z'
  const connectors: ManagedConnectorView[] = [
    {
      id: 'monid',
      name: 'Monid',
      status: 'exhausted',
      usage: { period: '2026-12', includedUsd: 5, spentUsd: 5, heldUsd: 0, resetsAt },
    },
    {
      id: 'google-meet',
      name: 'Google Meet',
      status: 'exhausted',
      meetingUsage: { period: '2026-12', usedMinutes: 300, includedMinutes: 300, resetsAt },
    },
  ]
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const shown: Record<string, string | undefined> = {}
  const expected: Record<string, string | undefined> = {}

  try {
    for (const [code, translated] of Object.entries({ en: {}, ...i18n.MESSAGES }))
      for (const { id } of connectors) {
        messages = translated
        const props = managedCatalogProps(connectors, id, () => undefined)

        assert.ok(props?.connectedSummary?.reason)
        await act(() =>
          root.render(
            createElement(CatalogConnector, {
              item: { ...item, key: id } as CatalogItem,
              installed: [],
              ...props,
              onAdd: () => undefined,
              onOpen: () => undefined,
            }),
          ),
        )
        shown[`${code} ${id}`] = container.querySelector('.sr-only + *')?.textContent
        expected[`${code} ${id}`] = props.connectedSummary.text
      }
    assert.equal(Object.keys(shown).length, 2 * i18n.LOCALES.length)
    assert.deepEqual(shown, expected)
  } finally {
    messages = {}
    await act(() => root.unmount())
  }
})
