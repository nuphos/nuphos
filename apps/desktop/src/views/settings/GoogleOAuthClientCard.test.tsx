import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider, notifyManager } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act } from 'react'

import { queryKeys } from '../../lib/query/keys'

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  Event: dom.Event,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const save = mock(() => Promise.resolve())

mock.module('../../api', () => ({ api: { atlasSetTeamGoogleClient: save } }))
mock.module('./useAdminName', () => ({ useAdminName: () => null }))
mock.module('../../components/ui/toast', () => ({ toast: { success: mock() } }))

const { createRoot } = await import('react-dom/client')
const { GoogleOAuthClientCard } = await import('./GoogleOAuthClientCard')

test('a secret-only edit keeps the original client ID when the query refreshes', async () => {
  const team = { id: 'team', name: 'Fixture', role: 'ADMINISTRATOR' as const }
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const key = queryKeys.teamGoogleClient(team.id)
  const container = document.createElement('div')
  const root = createRoot(container)

  notifyManager.setScheduler(queueMicrotask)
  client.setQueryData(key, { clientId: 'first' })
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <GoogleOAuthClientCard team={team} />
        </QueryClientProvider>,
      )
    })
    const id = container.querySelector<HTMLInputElement>('input[type=text]')
    const secret = container.querySelector<HTMLInputElement>('input[type=password]')
    const form = container.querySelector('form')

    assert.ok(id && secret && form)
    assert.equal(id.value, 'first')
    // Use the native setter so React sees a user edit rather than a controlled update.
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set

    assert.ok(setValue)
    await act(async () => {
      setValue.call(secret, 'fixture')
      secret.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      client.setQueryData(key, { clientId: 'replacement' })
    })
    assert.equal(id.value, 'first')
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    assert.deepEqual(save.mock.calls, [['team', 'first', 'fixture']])
    assert.equal(secret.value, '')
  } finally {
    await act(async () => root.unmount())
    client.clear()
  }
})

test('the card names every Google tool members connect through the client', async () => {
  const { GOOGLE_PROVIDERS } = await import('../../types')
  const { nameOf } = await import('./personalCredentials')
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const container = document.createElement('div')
  const root = createRoot(container)

  notifyManager.setScheduler(queueMicrotask)
  try {
    for (const [team, data] of [
      [
        { id: 'admin', name: 'Fixture', role: 'ADMINISTRATOR' as const },
        { clientId: null, composio: true },
      ],
      [{ id: 'configured', name: 'Fixture', role: 'VIEWER' as const }, { clientId: 'saved' }],
      [
        { id: 'optional', name: 'Fixture', role: 'VIEWER' as const },
        { clientId: null, composio: true },
      ],
    ] as const) {
      client.setQueryData(queryKeys.teamGoogleClient(team.id), data)
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <GoogleOAuthClientCard team={team} />
          </QueryClientProvider>,
        )
      })
      for (const provider of GOOGLE_PROVIDERS)
        assert.ok(container.textContent?.includes(nameOf(provider)), `${team.id}: ${provider}`)
    }
  } finally {
    await act(async () => root.unmount())
    client.clear()
  }
})

test('shows copyable redirect URIs for admins only when provided', async () => {
  const team = { id: 'team-uris', name: 'Fixture', role: 'ADMINISTRATOR' as const }
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  const key = queryKeys.teamGoogleClient(team.id)
  const container = document.createElement('div')
  const root = createRoot(container)
  const uris = [
    'https://api.example.com/personal-credentials/gmail/callback',
    'https://api.example.com/personal-credentials/google-drive/callback',
  ]
  const copied: string[] = []
  const originalClipboard = navigator.clipboard

  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: (text: string) => {
        copied.push(text)
        return Promise.resolve()
      },
    },
  })

  notifyManager.setScheduler(queueMicrotask)
  try {
    client.setQueryData(key, { clientId: null, composio: false, redirectUris: [] })
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <GoogleOAuthClientCard team={team} />
        </QueryClientProvider>,
      )
    })
    assert.ok(!container.textContent?.includes('Authorized redirect URIs'))

    await act(async () => {
      client.setQueryData(key, { clientId: null, composio: false, redirectUris: uris })
    })
    assert.ok(container.textContent?.includes('Authorized redirect URIs'))
    for (const uri of uris) assert.ok(container.textContent?.includes(uri))

    const copyButtons = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Copy URL"]')

    assert.equal(copyButtons.length, uris.length)
    await act(async () => {
      copyButtons[0]!.click()
    })
    assert.deepEqual(copied, [uris[0]])
  } finally {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: originalClipboard,
    })
    await act(async () => root.unmount())
    client.clear()
  }
})
