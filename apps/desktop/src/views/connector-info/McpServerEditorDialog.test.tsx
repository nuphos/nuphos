import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/connector-info/McpServerEditorDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { children: ReactNode; footer: ReactNode }) =>
    createElement('div', { role: 'dialog' }, props.children, props.footer),
}))

const { McpServerEditorDialog } = await import('./McpServerEditorDialog')
const { queryClient } = await import('../../lib/query/client')

async function render(api: Record<string, unknown> = {}) {
  const dom = new Window()

  Object.assign(dom, { api })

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

  await act(() =>
    root.render(
      createElement(McpServerEditorDialog, {
        teamId: 'team-1',
        target: 'new',
        onClose: () => {
          /* The dialog is never closed in this test. */
        },
      }),
    ),
  )
  const name = container.querySelector('input') as unknown as HTMLInputElement
  const save = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Save')

  assert.ok(save)
  const type = (value: string) =>
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), 'value')?.set as (
        next: string,
      ) => void

      setter.call(name, value)
      name.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
  const state = () => ({
    invalid: name.getAttribute('aria-invalid') === 'true',
    saveDisabled: (save as unknown as HTMLButtonElement).disabled,
  })

  return { container, name, type, state, unmount: () => act(() => root.unmount()) }
}

test('a name the backend would refuse is flagged at the field and cannot be saved', async () => {
  const { container, type, state, unmount } = await render()

  await type('MCP Portal')
  assert.deepEqual(state(), { invalid: true, saveDisabled: true })
  assert.match(container.textContent, /No spaces\./)

  await type('Nuphos-Tools')
  assert.deepEqual(state(), { invalid: true, saveDisabled: true })
  assert.match(container.textContent, /This name is reserved by Nuphos\./)

  // Surrounding spaces are trimmed before saving, so they are not a problem.
  await type(' mcp-portal ')
  assert.deepEqual(state(), { invalid: false, saveDisabled: false })
  await unmount()
})

test('the placeholder suggests a name the dialog accepts', async () => {
  const { name, type, state, unmount } = await render()

  const suggested = name.placeholder.replace(/^e\.g\. /, '')

  // The backend's MCP_SERVER_NAME_PATTERN; a placeholder with a space was itself refused.
  assert.match(suggested, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
  await type(suggested)
  assert.deepEqual(state(), { invalid: false, saveDisabled: false })
  await unmount()
})

/** Opens the dialog, picks Browser sign-in and waits for the redirect URL read. */
async function renderBrowserSignIn(redirectUri: string | null) {
  queryClient.clear()
  const view = await render({ atlasGetMcpOAuthCallback: () => Promise.resolve(redirectUri) })
  const radio = [...view.container.querySelectorAll('[role="radio"]')].find(
    (b) => b.textContent === 'Browser sign-in',
  )

  assert.ok(radio)
  await act(() => (radio as unknown as HTMLButtonElement).click())
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)))

  return view
}

test('browser sign-in shows the redirect URL to allow', async () => {
  const url = 'https://api.example.com/personal-credentials/custom-mcp/callback'
  const { container, unmount } = await renderBrowserSignIn(url)

  assert.ok(container.textContent.includes(`Redirect URL${url}`))
  await unmount()
})

test('a backend without a public HTTPS address says browser sign-in is unavailable', async () => {
  const { container, unmount } = await renderBrowserSignIn(null)

  assert.match(container.textContent, /Browser sign-in isn’t available on this Nuphos server/)
  assert.match(container.textContent, /set NUPHOS_PUBLIC_BACKEND_URL\./)
  await unmount()
})
