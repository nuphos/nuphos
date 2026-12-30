import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { McpServerInput, TeamMcpServer } from '../../types/mcp-servers'
import type { McpServerEditorTarget } from './mcpServerEditorDraft'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/connector-info/McpServerEditorDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: {
    title: ReactNode
    description?: ReactNode
    children: ReactNode
    footer: ReactNode
  }) =>
    createElement(
      'div',
      { role: 'dialog' },
      createElement('h2', null, props.title),
      props.description,
      props.children,
      props.footer,
    ),
}))

const { McpServerEditorDialog } = await import('./McpServerEditorDialog')
const { queryClient } = await import('../../lib/query/client')
const { CUSTOM_MCP_OAUTH_CHANGED } = await import('../settings/personalCredentials')

async function render(api: Record<string, unknown> = {}, target: McpServerEditorTarget = 'new') {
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
  let closed = 0

  await act(() =>
    root.render(
      createElement(McpServerEditorDialog, {
        teamId: 'team-1',
        target,
        onClose: () => {
          closed += 1
        },
      }),
    ),
  )
  const name = container.querySelector('input') as unknown as HTMLInputElement
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  const save = button('Save')

  assert.ok(save)
  const type = (value: string, input = name) =>
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
        ?.set as (next: string) => void

      setter.call(input, value)
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
  const typeUrl = (value: string) =>
    type(value, container.querySelectorAll('input')[1] as unknown as HTMLInputElement)
  const click = async (label: string) => {
    const found = button(label) as unknown as HTMLButtonElement | undefined

    assert.ok(found, `no "${label}" button`)
    await act(() => found.click())
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
  }
  const state = () => ({
    invalid: name.getAttribute('aria-invalid') === 'true',
    saveDisabled: (save as unknown as HTMLButtonElement).disabled,
  })

  return {
    container,
    name,
    type,
    typeUrl,
    click,
    state,
    closed: () => closed,
    window: dom,
    unmount: () => act(() => root.unmount()),
  }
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
async function renderBrowserSignIn(redirectUri: string | null, api: Record<string, unknown> = {}) {
  queryClient.clear()
  const view = await render({
    atlasGetMcpOAuthCallback: () => Promise.resolve(redirectUri),
    ...api,
  })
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

const redirectUrl = 'https://api.example.com/personal-credentials/custom-mcp/callback'
const signInServer: TeamMcpServer = {
  id: 'a'.repeat(24),
  name: 'Example',
  url: 'https://mcp.example.com/mcp',
  authType: 'oauth',
  oauthStatus: 'disconnected',
  headers: [],
  createdAt: '2026-12-25T00:00:00.000Z',
  updatedAt: '2026-12-25T00:00:00.000Z',
}

/** What the app dispatches when the browser comes back with a claimed or refused callback. */
function returnFromBrowser(payload: { serverId?: string; error?: string; reason?: string }) {
  return act(() => {
    window.dispatchEvent(
      new window.CustomEvent(CUSTOM_MCP_OAUTH_CHANGED, { detail: payload, cancelable: true }),
    )
  })
}

function failureActions(container: HTMLElement) {
  return [...container.querySelectorAll('button')]
    .map((button) => button.textContent)
    .filter((label) => ['Close', 'Try again', 'Edit server'].includes(label))
}

test('saving a browser sign-in server continues to sign-in, and a refusal can be retried', async () => {
  const opened: string[] = []
  const view = await renderBrowserSignIn(redirectUrl, {
    atlasCreateMcpServer: () => Promise.resolve(signInServer),
    atlasStartMcpServerOAuth: () =>
      Promise.resolve({ authorizeUrl: 'https://mcp.example.com/authorize' }),
    appOpenExternal: (url: string) => Promise.resolve(void opened.push(url)),
  })

  await view.type('Example')
  await view.typeUrl(signInServer.url)
  await view.click('Save')
  assert.equal(view.container.querySelector('h2')?.textContent, 'Sign in to Example')
  assert.match(view.container.textContent, /The server is saved\. Sign in to check that it works\./)
  assert.ok(view.container.textContent.includes(redirectUrl))
  assert.equal(view.closed(), 0)

  await view.click('Sign in')
  assert.deepEqual(opened, ['https://mcp.example.com/authorize'])
  assert.match(view.container.textContent, /Finish signing in in your browser/)

  await returnFromBrowser({ error: 'access_denied' })
  assert.match(view.container.textContent, /Access was denied on the sign-in page\./)
  assert.deepEqual(failureActions(view.container), ['Close', 'Try again'])

  await view.click('Try again')
  assert.equal(opened.length, 2)

  await returnFromBrowser({ serverId: signInServer.id })
  assert.equal(view.closed(), 1)
  await view.unmount()
})

test('changing the URL of a browser sign-in server warns that everyone is signed out', async () => {
  queryClient.clear()
  const view = await render(
    { atlasGetMcpOAuthCallback: () => Promise.resolve(redirectUrl) },
    signInServer,
  )
  const warning = /Saving signs everyone out of this server\./

  assert.doesNotMatch(view.container.textContent, warning)
  await view.typeUrl('https://mcp.example.com/other')
  assert.match(view.container.textContent, warning)
  await view.typeUrl(signInServer.url)
  assert.doesNotMatch(view.container.textContent, warning)
  await view.unmount()
})

const headerServer: TeamMcpServer = {
  id: '0123456789abcdef01234568',
  name: 'Homelab',
  url: 'https://mcp.example.com/mcp',
  authType: 'headers',
  headers: ['Authorization'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

async function saveHeaderServer(check: () => Promise<unknown>) {
  queryClient.clear()
  const view = await render({
    atlasGetMcpOAuthCallback: () => Promise.resolve(redirectUrl),
    atlasCreateMcpServer: () => Promise.resolve(headerServer),
    atlasTestMcpServer: check,
  })

  await view.type(headerServer.name)
  await view.typeUrl(headerServer.url)
  await view.click('Save')

  return view
}

test('saving static headers the server rejects says so, and offers to edit them', async () => {
  const view = await saveHeaderServer(() =>
    Promise.resolve({ ok: false, reason: 'rejected', status: 401, offersSignIn: true }),
  )

  assert.equal(view.container.querySelector('h2')?.textContent, 'Homelab')
  assert.match(view.container.textContent, /The server is saved\./)
  assert.match(view.container.textContent, /The server rejected these headers \(HTTP 401\)/)
  assert.match(view.container.textContent, /The server also offers browser sign-in\./)
  assert.equal(view.closed(), 0)

  await view.click('Edit server')
  assert.equal(view.container.querySelector('h2')?.textContent, 'Edit MCP server')
  await view.unmount()
})

test('a check that timed out names no number of seconds, as more than one limit ends it', async () => {
  const view = await saveHeaderServer(() => Promise.resolve({ ok: false, reason: 'timeout' }))

  assert.match(view.container.textContent, /It did not answer in time\./)
  await view.unmount()
})

for (const [status, text] of [
  [405, 'Only Streamable HTTP is supported. Its address often ends in /mcp.'],
  [404, 'Check the URL.'],
  [503, 'The server returned an error. Try again later.'],
] as const) {
  test(`a check answered with HTTP ${String(status)} says what to look at`, async () => {
    const view = await saveHeaderServer(() =>
      Promise.resolve({ ok: false, reason: 'http', status }),
    )

    assert.ok(view.container.textContent.includes(text))
    assert.equal(view.container.textContent.includes('Check the URL.'), status === 404)
    await view.unmount()
  })
}

test('the dialog can be closed while the connection is still being checked', async () => {
  const view = await saveHeaderServer(() => Promise.withResolvers<never>().promise)

  assert.match(view.container.textContent, /Checking the connection…/)
  await view.click('Close')
  assert.equal(view.closed(), 1)
  await view.unmount()
})

for (const [when, check] of [
  ['passes', () => Promise.resolve({ ok: true })],
  ['cannot run, as on an older backend', () => Promise.reject(new Error('404'))],
] as const) {
  test(`the dialog closes by itself when the check ${when}`, async () => {
    const view = await saveHeaderServer(check)

    assert.equal(view.closed(), 1)
    await view.unmount()
  })
}

test('a refused claim shows the reason the backend gave', async () => {
  const view = await renderBrowserSignIn(redirectUrl, {
    atlasCreateMcpServer: () => Promise.resolve(signInServer),
    atlasStartMcpServerOAuth: () =>
      Promise.resolve({ authorizeUrl: 'https://mcp.example.com/authorize' }),
    appOpenExternal: () => Promise.resolve(),
  })

  await view.type('Example')
  await view.typeUrl(signInServer.url)
  await view.click('Save')
  await view.click('Sign in')
  await returnFromBrowser({
    serverId: signInServer.id,
    error: 'reauth_required',
    reason: 'Enter a code.',
  })
  assert.match(view.container.textContent, /Enter a code\./)
  assert.doesNotMatch(view.container.textContent, /reauth_required/)
  await view.unmount()
})

test('a refused Client ID leads back to the form, which updates the server just saved', async () => {
  const created: unknown[] = []
  const updated: { id: string; clientId: unknown }[] = []
  const withClientId = { ...signInServer, oauth: { clientId: 'wrong-id', scopes: ['read'] } }
  const view = await renderBrowserSignIn(redirectUrl, {
    atlasCreateMcpServer: (_team: string, input: unknown) => {
      created.push(input)

      return Promise.resolve(withClientId)
    },
    atlasUpdateMcpServer: (_team: string, id: string, input: McpServerInput) => {
      updated.push({ id, clientId: input.oauth?.clientId })

      return Promise.resolve(withClientId)
    },
    atlasStartMcpServerOAuth: () =>
      Promise.resolve({ authorizeUrl: 'https://mcp.example.com/authorize' }),
    appOpenExternal: () => Promise.resolve(),
  })

  await view.type('Example')
  await view.typeUrl(signInServer.url)
  await view.click('Save')
  await view.click('Sign in')
  await returnFromBrowser({ serverId: signInServer.id, error: 'invalid_client' })
  assert.match(
    view.container.textContent,
    /The server refused the Client ID or secret\. Check them under Advanced\./,
  )
  // Trying again cannot work until the form is fixed, so the dialog does not offer it.
  assert.deepEqual(failureActions(view.container), ['Close', 'Edit server'])
  await view.click('Edit server')

  assert.equal(view.container.querySelector('h2')?.textContent, 'Edit MCP server')
  const values = [...view.container.querySelectorAll('input')].map((input) => input.value)

  // Advanced is open, with what was saved still in it.
  assert.ok(values.includes('wrong-id') && values.includes('read'), values.join(' | '))
  assert.equal(values[0], 'Example')

  await view.click('Save')
  assert.equal(created.length, 1)
  assert.deepEqual(updated, [{ id: signInServer.id, clientId: 'wrong-id' }])
  assert.equal(view.container.querySelector('h2')?.textContent, 'Sign in to Example')
  await view.unmount()
})

test('switching a browser sign-in server to static headers warns that sign-ins are removed', async () => {
  queryClient.clear()
  const view = await render(
    { atlasGetMcpOAuthCallback: () => Promise.resolve(redirectUrl) },
    signInServer,
  )
  const warning = /Switching removes everyone's sign-ins\./

  assert.doesNotMatch(view.container.textContent, warning)
  await view.click('Static headers')
  assert.match(view.container.textContent, warning)
  await view.unmount()
})
