import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ConnectCardContextValue } from './connectCardContext'

const personalCredentials = await import('../../../views/settings/personalCredentials')
const connectCustomMcpServer = mock(
  async (): Promise<{ ok: true } | { ok: false; reason?: string }> => ({ ok: true }),
)

mock.module('../../../views/settings/personalCredentials', () => ({
  ...personalCredentials,
  connectCustomMcpServer,
}))

const { ConnectCardContext } = await import('./connectCardContext')
const { parseConnectRequest } = await import('./connectCardModel')
const { allCredentialAccess } = await import('./credentialAccess')
const { CustomMcpConnectCard } = await import('./CustomMcpConnectCard')
const { customMcpConnectStatus } = await import('./customMcpCardModel')

const SERVER_ID = '65f000000000000000000001'

function setUpDom() {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    CustomEvent: dom.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }

  return dom
}

test('parseConnectRequest parses custom MCP credentials and rejects invalid or mixed refs', () => {
  assert.deepEqual(
    parseConnectRequest({
      category: 'integration',
      question: 'Sign in',
      credentials: [{ provider: 'mcp', id: SERVER_ID }],
    }),
    { mcpServerIds: [SERVER_ID], reason: 'Sign in', personal: false },
  )
  assert.equal(
    parseConnectRequest({
      category: 'integration',
      credentials: [{ provider: 'mcp', id: 'not-a-hex-id' }],
    }),
    null,
  )
  assert.equal(
    parseConnectRequest({
      category: 'integration',
      credentials: [
        { provider: 'personal', id: 'github' },
        { provider: 'mcp', id: SERVER_ID },
      ],
    }),
    null,
  )
})

test('customMcpConnectStatus distinguishes idle, expired, available, and connected', () => {
  const empty = { ...allCredentialAccess({}), mcpServerIds: [] }
  const selected = { ...empty, mcpServerIds: [SERVER_ID] }

  assert.equal(
    customMcpConnectStatus(SERVER_ID, empty, [
      { id: SERVER_ID, authType: 'oauth', oauthStatus: 'not_signed_in' },
    ]),
    'idle',
  )
  assert.equal(
    customMcpConnectStatus(SERVER_ID, selected, [
      { id: SERVER_ID, authType: 'oauth', oauthStatus: 'expired' },
    ]),
    'expired',
  )
  assert.equal(
    customMcpConnectStatus(SERVER_ID, empty, [
      { id: SERVER_ID, authType: 'oauth', oauthStatus: 'connected' },
    ]),
    'available',
  )
  assert.equal(
    customMcpConnectStatus(SERVER_ID, selected, [
      { id: SERVER_ID, authType: 'oauth', oauthStatus: 'connected' },
    ]),
    'connected',
  )
})

test('CustomMcpConnectCard handles sign-in completion and inline error without extra toasts', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const onChange = mock()
  const onOpen = mock()
  const makeAccess = (oauthStatus: 'not_signed_in' | 'connected', mcpServerIds: string[]) =>
    ({
      value: { ...allCredentialAccess({}), mcpServerIds },
      options: {
        mcpServers: [
          {
            id: SERVER_ID,
            name: 'Linear MCP',
            url: 'https://mcp.linear.example/mcp',
            authType: 'oauth' as const,
            oauthStatus,
          },
        ],
      },
      onChange,
      onOpen,
    }) as unknown as NonNullable<ConnectCardContextValue['credentials']>

  const renderCard = (access: NonNullable<ConnectCardContextValue['credentials']>) =>
    root.render(
      createElement(
        ConnectCardContext.Provider,
        { value: { send: () => true, credentials: access } },
        createElement(CustomMcpConnectCard, {
          toolCallId: 'call-mcp-1',
          teamId: 'team-1',
          serverIds: [SERVER_ID],
          reason: 'Need Linear MCP',
          state: 'open',
        }),
      ),
    )

  await act(() => renderCard(makeAccess('not_signed_in', [])))

  assert.ok(container.textContent?.includes('Sign in to Linear MCP'), container.textContent)
  assert.ok(
    container.textContent?.includes(
      "This task needs your own account on Linear MCP. You'll sign in in your browser, then it continues automatically.",
    ),
    container.textContent,
  )

  const signInBtn = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Sign in',
  )

  assert.ok(signInBtn, container.textContent)
  await act(() => (signInBtn as unknown as HTMLElement).click())
  assert.deepEqual(connectCustomMcpServer.mock.calls.at(-1), [
    'team-1',
    SERVER_ID,
    { silent: true },
  ])

  const failEvent = new dom.CustomEvent(personalCredentials.CUSTOM_MCP_OAUTH_CHANGED, {
    detail: { provider: 'custom-mcp', error: 'access_denied' },
    cancelable: true,
  })

  await act(() => {
    dom.dispatchEvent(failEvent)
  })
  assert.equal(failEvent.defaultPrevented, true)
  assert.ok(
    container.textContent?.includes(
      "Sign-in didn't finish: Access was denied on the sign-in page.",
    ),
    container.textContent,
  )

  const retryBtn = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Sign in',
  )

  assert.ok(retryBtn)
  await act(() => (retryBtn as unknown as HTMLElement).click())
  const refusedEvent = new dom.CustomEvent(personalCredentials.CUSTOM_MCP_OAUTH_CHANGED, {
    detail: { provider: 'custom-mcp', error: 'reauth_required', reason: 'Enter a code.' },
    cancelable: true,
  })

  await act(() => {
    dom.dispatchEvent(refusedEvent)
  })
  assert.ok(
    container.textContent?.includes("Sign-in didn't finish: Enter a code."),
    container.textContent,
  )

  const againBtn = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Sign in',
  )

  assert.ok(againBtn)
  await act(() => (againBtn as unknown as HTMLElement).click())
  const okEvent = new dom.CustomEvent(personalCredentials.CUSTOM_MCP_OAUTH_CHANGED, {
    detail: { provider: 'custom-mcp', serverId: SERVER_ID, teamId: 'team-1' },
    cancelable: true,
  })

  await act(() => {
    dom.dispatchEvent(okEvent)
  })
  assert.equal(okEvent.defaultPrevented, true)
  assert.equal(onOpen.mock.calls.length, 1)
  assert.deepEqual(onChange.mock.calls.at(-1)?.[0].mcpServerIds, [SERVER_ID])

  // Once options reload with the connected status and selected id, card shows done state.
  await act(() => renderCard(makeAccess('connected', [SERVER_ID])))
  assert.ok(container.textContent?.includes('Connected'), container.textContent)

  await act(() => root.unmount())
})

test('CustomMcpConnectCard shows why starting sign-in failed and clears it on retry', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const access = {
    value: { ...allCredentialAccess({}), mcpServerIds: [] },
    options: {
      mcpServers: [
        {
          id: SERVER_ID,
          name: 'Ads MCP',
          url: 'https://mcp.ads.example/ads',
          authType: 'oauth' as const,
          oauthStatus: 'not_signed_in' as const,
        },
      ],
    },
    onChange: mock(),
    onOpen: mock(),
  } as unknown as NonNullable<ConnectCardContextValue['credentials']>

  await act(() =>
    root.render(
      createElement(
        ConnectCardContext.Provider,
        { value: { send: () => true, credentials: access } },
        createElement(CustomMcpConnectCard, {
          toolCallId: 'call-mcp-reason',
          teamId: 'team-1',
          serverIds: [SERVER_ID],
          reason: 'Need Ads MCP',
          state: 'open',
        }),
      ),
    ),
  )
  const signIn = () =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === 'Sign in') as
      HTMLElement | undefined

  connectCustomMcpServer.mockImplementationOnce(async () => ({
    ok: false,
    reason: 'Could not discover OAuth 2.1 authorization metadata for this MCP server.',
  }))
  await act(() => signIn()?.click())
  assert.ok(
    container.textContent?.includes(
      "Sign-in didn't finish: Could not discover OAuth 2.1 authorization metadata for this MCP server.",
    ),
    container.textContent,
  )

  connectCustomMcpServer.mockImplementationOnce(async () => ({ ok: false }))
  await act(() => signIn()?.click())
  assert.ok(
    container.textContent?.includes("Sign-in didn't finish. Try again."),
    container.textContent,
  )
  assert.ok(!container.textContent?.includes('Could not discover'), container.textContent)

  await act(() => root.unmount())
})

test('CustomMcpConnectCard never mutates credentials in closed cards or cards that did not start sign-in', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const onChangeOpen = mock()
  const onOpenOpen = mock()
  const onChangeClosed = mock()
  const onOpenClosed = mock()

  const baseOptions = {
    mcpServers: [
      {
        id: SERVER_ID,
        name: 'Linear MCP',
        url: 'https://mcp.linear.example/mcp',
        authType: 'oauth' as const,
        oauthStatus: 'not_signed_in' as const,
      },
    ],
  }

  await act(() =>
    root.render(
      createElement(
        'div',
        null,
        createElement(
          ConnectCardContext.Provider,
          {
            value: {
              send: () => true,
              credentials: {
                value: { ...allCredentialAccess({}), mcpServerIds: [] },
                options: baseOptions,
                onChange: onChangeOpen,
                onOpen: onOpenOpen,
              } as unknown as NonNullable<ConnectCardContextValue['credentials']>,
            },
          },
          createElement(CustomMcpConnectCard, {
            toolCallId: 'call-open-idle',
            teamId: 'team-1',
            serverIds: [SERVER_ID],
            reason: 'Idle open card',
            state: 'open',
          }),
        ),
        createElement(
          ConnectCardContext.Provider,
          {
            value: {
              send: () => true,
              credentials: {
                value: { ...allCredentialAccess({}), mcpServerIds: [] },
                options: baseOptions,
                onChange: onChangeClosed,
                onOpen: onOpenClosed,
              } as unknown as NonNullable<ConnectCardContextValue['credentials']>,
            },
          },
          createElement(CustomMcpConnectCard, {
            toolCallId: 'call-closed',
            teamId: 'team-1',
            serverIds: [SERVER_ID],
            reason: 'Closed card',
            state: 'closed',
          }),
        ),
      ),
    ),
  )

  const externalEvent = new dom.CustomEvent(personalCredentials.CUSTOM_MCP_OAUTH_CHANGED, {
    detail: { provider: 'custom-mcp', serverId: SERVER_ID, teamId: 'team-1' },
    cancelable: true,
  })

  await act(() => {
    dom.dispatchEvent(externalEvent)
  })
  assert.equal(externalEvent.defaultPrevented, false)
  // Open idle card reloads options so it can offer "Use in task", without mutating selection.
  assert.equal(onOpenOpen.mock.calls.length, 1)
  assert.equal(onChangeOpen.mock.calls.length, 0)
  // Closed card does nothing at all.
  assert.equal(onOpenClosed.mock.calls.length, 0)
  assert.equal(onChangeClosed.mock.calls.length, 0)

  await act(() => root.unmount())
})
