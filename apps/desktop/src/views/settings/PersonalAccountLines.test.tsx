import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { canConnectAnotherAccount, credentialsFor } from './personalAccounts'

import type { PersonalCredential } from '../../types'

// Run with: cd apps/desktop && bun test src/views/settings/PersonalAccountLines.test.tsx

const { PersonalAccountLines } = await import('./PersonalAccountLines')

async function render(element: ReturnType<typeof createElement>) {
  const dom = new Window()

  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  await act(() => root.render(element))

  return { container, unmount: () => act(() => root.unmount()) }
}

const account = (login: string, status?: PersonalCredential['status']): PersonalCredential => ({
  id: login,
  provider: 'github',
  login,
  workspaceName: null,
  connectedAt: '2026-01-01T00:00:00.000Z',
  ...(status ? { status } : {}),
})
const ignore = () => null
const buttons = (container: { querySelectorAll: (s: string) => Iterable<Element> }) =>
  [...container.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))

const gmail = (login: string, teamId: string): PersonalCredential => ({
  ...account(login),
  provider: 'gmail',
  teamId,
})

test('Gmail lists both accounts in this team with separate disconnects and offers another', async () => {
  const credentials = [
    gmail('a@example.com', 'team'),
    gmail('other@example.com', 'other'),
    gmail('b@example.com', 'team'),
  ]
  const disconnected: string[] = []
  const { container, unmount } = await render(
    createElement(PersonalAccountLines, {
      accounts: credentialsFor(credentials, 'gmail', 'team'),
      busy: false,
      canAddMore: canConnectAnotherAccount('gmail', { clientId: null, composio: true }),
      onDisconnect: (a: PersonalCredential) => disconnected.push(a.id),
      onReconnect: ignore,
      onConnectAnother: ignore,
    }),
  )

  assert.deepEqual(
    [...container.querySelectorAll('p')].map((p) => p.textContent),
    ['Connected as a@example.com', 'Connected as b@example.com'],
  )
  const actions = [...container.querySelectorAll('button')]

  assert.deepEqual(
    actions.map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ['Disconnect a@example.com', 'Disconnect b@example.com', 'Connect another account'],
  )
  await act(() => actions[1].click())
  await act(() => actions[0].click())
  assert.deepEqual(disconnected, ['b@example.com', 'a@example.com'])
  await unmount()
})

test('an account the provider refused says so and reconnects that account', async () => {
  const reconnected: string[] = []
  const { container, unmount } = await render(
    createElement(PersonalAccountLines, {
      accounts: [account('octo-dev', 'connected'), account('octo-old', 'reconnect_required')],
      busy: false,
      canAddMore: false,
      onDisconnect: ignore,
      onReconnect: (a: PersonalCredential) => reconnected.push(a.login),
      onConnectAnother: ignore,
    }),
  )
  const lines = [...container.querySelectorAll('p')].map((p) => p.textContent)

  assert.deepEqual(lines, ['Connected as octo-dev', 'octo-old · Reconnect required'])
  assert.deepEqual(buttons(container), [
    'Disconnect octo-dev',
    'Reconnect octo-old',
    'Disconnect octo-old',
  ])

  await act(() =>
    (container.querySelector('button[aria-label="Reconnect octo-old"]') as HTMLElement).click(),
  )
  assert.deepEqual(reconnected, ['octo-old'])
  await unmount()
})

test('an account from a backend without status stays connected', async () => {
  const { container, unmount } = await render(
    createElement(PersonalAccountLines, {
      accounts: [account('octo-dev')],
      busy: false,
      canAddMore: false,
      onDisconnect: ignore,
      onReconnect: ignore,
      onConnectAnother: ignore,
    }),
  )

  assert.equal(container.querySelector('p')?.textContent, 'Connected as octo-dev')
  assert.deepEqual(buttons(container), ['Disconnect octo-dev'])
  await unmount()
})

test('Reconnect required stays outside the truncated login so a long email cannot clip it', async () => {
  const { container, unmount } = await render(
    createElement(PersonalAccountLines, {
      accounts: [
        account(
          'a-very-long-address-for-a-mailbox@a-long-example-domain.com',
          'reconnect_required',
        ),
      ],
      busy: false,
      canAddMore: false,
      onDisconnect: ignore,
      onReconnect: ignore,
      onConnectAnother: ignore,
    }),
  )
  const status = [...container.querySelectorAll('span')].find((s) =>
    s.textContent?.includes('Reconnect required'),
  )

  assert.ok(status)
  assert.equal(status.closest('.truncate'), null)
  await unmount()
})
