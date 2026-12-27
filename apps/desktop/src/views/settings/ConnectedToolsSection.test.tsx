import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ConnectedTool, SignInSession } from '../../types'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/ConnectedToolsSection.test.tsx

const toasts: string[] = []

mock.module('../../components/ui/toast', () => ({
  toast: {
    success: (message: string) => toasts.push(message),
    error: (message: string) => toasts.push(message),
    apiError: (message: string) => toasts.push(message),
  },
}))
mock.module('../../components/ConfirmDialog', () => ({
  ConfirmDialog: (props: {
    open: boolean
    title: string
    description: ReactNode
    onConfirm: () => void
    onClose: () => void
  }) =>
    props.open
      ? createElement(
          'div',
          { role: 'alertdialog' },
          createElement('h2', null, props.title),
          props.description,
          createElement(
            'button',
            {
              onClick: () => {
                props.onConfirm()
                props.onClose()
              },
            },
            'Confirm',
          ),
          createElement('button', { onClick: props.onClose }, 'Cancel'),
        )
      : null,
}))

// As the main process passes a backend refusal on.
const refusal = (code: string) =>
  new Error(`__ATLAS_API_ERROR__${JSON.stringify({ code, message: code })}`)

const tool = (id: string, extra: Partial<ConnectedTool> = {}): ConnectedTool => ({
  id,
  name: `Tool ${id}`,
  host: `${id}.example.com`,
  local: false,
  connectedAt: '2026-01-05T10:00:00.000Z',
  lastUsedAt: new Date().toISOString(),
  ...extra,
})

const session = (id: string, current: boolean): SignInSession => ({
  id,
  current,
  createdAt: '2026-01-05T10:00:00.000Z',
  lastUsedAt: '2026-01-05T10:00:00.000Z',
  ip: null,
  city: null,
  country: null,
  client: 'nuphos-desktop/1.0.0',
  userAgent: null,
})

type Server = {
  tools: () => Promise<ConnectedTool[]>
  disconnect?: (id: string) => Promise<void>
  sessions?: () => Promise<SignInSession[]>
}

async function mount(server: Server) {
  toasts.length = 0
  const dom = new Window()

  Object.assign(dom, {
    api: {
      atlasListSignInSessions:
        server.sessions ?? (async () => [session('here', true), session('there', false)]),
      atlasListConnectedTools: server.tools,
      atlasDisconnectTool: server.disconnect,
    },
  })
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const { SignedInDevicesSection } = await import('./SignedInDevicesSection')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 5)))

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: new QueryClient({ defaultOptions: { queries: { retry: false } } }) },
        createElement(SignedInDevicesSection, {
          onSignOut: () => {
            /* Not pressed here. */
          },
        }),
      ),
    ),
  )
  await settle()

  return {
    text: () => container.textContent ?? '',
    press: async (label: string) => {
      const found = ([...container.querySelectorAll('button')] as unknown as HTMLElement[]).find(
        (one) => one.textContent === label,
      )

      assert.ok(found, `no ${label} button in: ${container.textContent}`)
      await act(() => found.click())
      await settle()
    },
    unmount: () => act(() => root.unmount()),
  }
}

test('disconnecting asks first, then ends only that connection', async () => {
  let tools = [tool('a'), tool('b')]
  const ended: string[] = []
  const page = await mount({
    tools: async () => tools,
    disconnect: async (id) => {
      ended.push(id)
      tools = tools.filter((one) => one.id !== id)
    },
  })

  assert.ok(page.text().includes('Tool a'))
  assert.ok(page.text().includes('a.example.com'))
  await page.press('Disconnect')
  assert.ok(page.text().includes('Disconnect Tool a?'))
  assert.ok(page.text().includes('Anything the tool already created stays.'))
  await page.press('Cancel')
  assert.deepEqual(ended, [])

  await page.press('Disconnect')
  await page.press('Confirm')
  assert.deepEqual(ended, ['a'])
  assert.ok(!page.text().includes('Tool a'))
  assert.ok(page.text().includes('Tool b'))
  assert.deepEqual(toasts, ['Disconnected Tool a'])
  await page.unmount()
})

test('a connection that already ended counts as disconnected', async () => {
  let tools = [tool('a')]
  const page = await mount({
    tools: async () => tools,
    disconnect: async () => {
      tools = []
      throw refusal('not_found')
    },
  })

  await page.press('Disconnect')
  await page.press('Confirm')
  assert.deepEqual(toasts, ['Disconnected Tool a'])
  assert.ok(page.text().includes('No connected AI tools'))
  await page.unmount()
})

test('a failed disconnect keeps the tool listed', async () => {
  const page = await mount({
    tools: async () => [tool('a')],
    disconnect: async () => {
      throw refusal('internal_error')
    },
  })

  await page.press('Disconnect')
  await page.press('Confirm')
  assert.deepEqual(toasts, ['Couldn’t disconnect Tool a. Try again.'])
  assert.ok(page.text().includes('Tool a'))
  await page.unmount()
})

test('a list that did not load can be retried, and the devices stay', async () => {
  let down = true
  const page = await mount({
    tools: async () => {
      if (down) throw refusal('internal_error')

      return []
    },
  })

  assert.ok(page.text().includes('Couldn’t load your connected AI tools.'))
  assert.ok(page.text().includes('Sign out all other devices'))
  down = false
  await page.press('Retry')
  assert.ok(page.text().includes('No connected AI tools'))
  await page.unmount()
})

test('signing out other devices says the tools stay connected', async () => {
  const page = await mount({ tools: async () => [] })

  assert.ok(page.text().includes('Connected AI tools stay connected.'))
  await page.press('Sign out all other devices')
  assert.ok(
    page
      .text()
      .includes(
        'Every device except this one will need to sign in again. Connected AI tools stay connected.',
      ),
  )
  await page.unmount()
})

test('a backend without the list, or a sign-in that may not read it, shows no section', async () => {
  const old = await mount({
    tools: async () => {
      throw refusal('route_not_found')
    },
  })

  assert.ok(!old.text().includes('AI tools that can use your Nuphos account'))
  assert.ok(old.text().includes('Sign out all other devices'))
  await old.unmount()

  const refuse = async () => {
    throw refusal('session_required')
  }
  const again = await mount({ tools: refuse, sessions: refuse })

  assert.ok(!again.text().includes('AI tools that can use your Nuphos account'))
  assert.ok(again.text().includes('Sign in again to manage your devices.'))
  await again.unmount()
})
