import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ConnectCardContextValue } from './connectCardContext'
import type { ReactNode } from 'react'

// The reason field's voice input reads the team role, which needs no query client here.
mock.module('../../../hooks/useTeamRole', () => ({ useTeamRole: () => 'ADMINISTRATOR' }))
mock.module('../MessageResponse', () => ({
  MessageResponse: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))

const { SecretCard } = await import('./SecretCard')
const { ConnectCardContext } = await import('./connectCardContext')
const { DecisionAnswersContext } = await import('./decisionAnswers')

test('a secret request can be dismissed instead of answered, and never sends a value', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const sent: string[] = []
  const dismissed: string[] = []
  let withdrawn = false
  const ctx: ConnectCardContextValue = {
    send: (text) => {
      sent.push(text)

      return true
    },
    answer: () => true,
    dismiss: (card, reason) => {
      dismissed.push(`${card.toolCallId}:${reason ?? ''}`)

      return Promise.resolve(withdrawn)
    },
    saveSecret: () => Promise.resolve('/secrets/TOKEN'),
  }
  const render = (value: ConnectCardContextValue) =>
    act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value },
          createElement(SecretCard, {
            toolCallId: 's1',
            name: 'CLOUDFLARE_TOKEN',
            reason: 'To purge the cache.',
            state: 'open',
          }),
        ),
      ),
    )
  const button = (label: string) =>
    ([...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]).find(
      (item) => item.textContent === label,
    )
  const click = (label: string) => act(async () => button(label)?.click())

  try {
    await render(ctx)
    assert.notEqual(button('Dismiss'), undefined)

    // Dismiss asks for its optional reason first, and sends nothing until it is confirmed.
    await click('Dismiss')
    assert.deepEqual(dismissed, [])
    // A dismiss the server refused leaves the card as it was.
    await click('Dismiss↵')
    assert.deepEqual(dismissed, ['s1:'])
    assert.notEqual(container.querySelector('input[type="password"]'), null)

    withdrawn = true
    await click('Dismiss↵')
    assert.deepEqual(dismissed, ['s1:', 's1:'])
    assert.match(container.textContent ?? '', /Dismissed\. It carries on without an answer\./)
    assert.equal(container.querySelector('input'), null)
    assert.equal(button('Dismiss'), undefined)
    // Declining sends nothing in the conversation: least of all a value.
    assert.deepEqual(sent, [])

    // Whoever cannot answer here is offered no Dismiss either.
    await act(() => root.unmount())
    const again = createRoot(container as unknown as HTMLElement)

    await act(() =>
      again.render(
        createElement(
          ConnectCardContext.Provider,
          { value: { ...ctx, answer: undefined } },
          createElement(SecretCard, {
            toolCallId: 's2',
            name: 'CLOUDFLARE_TOKEN',
            reason: 'To purge the cache.',
            state: 'open',
          }),
        ),
      ),
    )
    assert.equal(button('Dismiss'), undefined)
    await act(() => again.unmount())
  } finally {
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('while a dismissal is in flight, the value cannot be sent', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const saved: string[] = []
  // The server has not answered the dismissal yet.
  let release: ((withdrawn: boolean) => void) | undefined
  const ctx: ConnectCardContextValue = {
    send: () => true,
    answer: () => true,
    dismiss: () =>
      new Promise<boolean>((resolve) => {
        release = resolve
      }),
    saveSecret: (name) => {
      saved.push(name)

      return Promise.resolve('/secrets/TOKEN')
    },
  }
  const button = (label: string) =>
    ([...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]).find(
      (item) => item.textContent === label,
    )

  try {
    await act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value: ctx },
          createElement(SecretCard, {
            toolCallId: 's1',
            name: 'CLOUDFLARE_TOKEN',
            reason: 'To purge the cache.',
            state: 'open',
          }),
        ),
      ),
    )
    await act(async () => {
      const input = container.querySelector('input') as unknown as HTMLInputElement
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(input, 'secret-value')
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    await act(async () => button('Dismiss')?.click())
    await act(async () => button('Dismiss↵')?.click())
    assert.equal(button('Send securely')?.disabled, true)
    await act(async () => button('Send securely')?.click())
    assert.deepEqual(saved, [])

    await act(async () => release?.(true))
    assert.equal(container.querySelector('input'), null)
    assert.deepEqual(saved, [])
    await act(() => root.unmount())
  } finally {
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})

test('a value sealed for a connector says it never reaches the runtime, not that it is written to a file', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const card = (forConnector?: true) =>
    renderToStaticMarkup(
      createElement(SecretCard, {
        toolCallId: 'call-1',
        name: 'MCP_API_KEY',
        reason: 'Connecting the MCP server needs its API key.',
        forConnector,
        state: 'open',
      }),
    )

  assert.match(card(true), /sealed for the connector and never reaches the runtime/)
  assert.doesNotMatch(card(true), /written to a file/)
  assert.match(card(), /written to a file on the runtime/)
})

test('once saved, a value sealed for a connector says it is sealed, not saved on the runtime', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  // Once answered, the card is one line.
  const done = (forConnector?: true) =>
    renderToStaticMarkup(
      createElement(
        DecisionAnswersContext.Provider,
        { value: new Map([['call-1', { option: '' }]]) },
        createElement(SecretCard, {
          toolCallId: 'call-1',
          name: 'MCP_API_KEY',
          reason: 'Connecting the MCP server needs its API key.',
          forConnector,
          state: 'open',
        }),
      ),
    )

  assert.match(done(true), /Sealed for the connector\./)
  assert.doesNotMatch(done(true), /Saved on the runtime/)
  assert.match(done(), /Saved on the runtime\./)
})

test('when sealing fails, the card says it could not seal it, not that it could not save it on the runtime', async () => {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  // The backend refuses the value, so the card shows its failure line.
  const ctx: ConnectCardContextValue = {
    send: () => true,
    saveSecret: () => Promise.reject(new Error('offline')),
  }
  const failure = async (forConnector?: true) => {
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    await act(() =>
      root.render(
        createElement(
          ConnectCardContext.Provider,
          { value: ctx },
          createElement(SecretCard, {
            toolCallId: 'call-1',
            name: 'MCP_API_KEY',
            reason: 'Connecting the MCP server needs its API key.',
            forConnector,
            state: 'open',
          }),
        ),
      ),
    )
    await act(async () => {
      const input = container.querySelector('input') as unknown as HTMLInputElement
      const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

      setValue?.call(input, 'secret-value')
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    await act(async () =>
      ([...container.querySelectorAll('button')] as unknown as HTMLButtonElement[])
        .find((item) => item.textContent === 'Send securely')
        ?.click(),
    )
    const text = container.textContent ?? ''

    await act(() => root.unmount())

    return text
  }

  try {
    const sealed = await failure(true)

    assert.match(sealed, /Could not seal it for the connector\. Try again\./)
    assert.doesNotMatch(sealed, /Could not save it on the runtime/)
    assert.match(await failure(), /Could not save it on the runtime\. Try again\./)
  } finally {
    for (const [key, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
  }
})
