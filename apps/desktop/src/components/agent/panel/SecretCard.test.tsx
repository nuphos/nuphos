import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useState } from 'react'

import type { UserInfo } from '../../../types'
import type { ConnectCardContextValue } from './connectCardContext'
import type { ComponentProps, ReactNode } from 'react'

// The reason field's voice input reads the team role, which needs no query client here.
mock.module('../../../hooks/useTeamRole', () => ({ useTeamRole: () => 'ADMINISTRATOR' }))
mock.module('../MessageResponse', () => ({
  MessageResponse: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}))

const { SecretCard: Card } = await import('./SecretCard')
const { CurrentUserContext } = await import('../../../hooks/useCurrentUser')
const { ConnectCardContext } = await import('./connectCardContext')
const { DecisionAnswersContext } = await import('./decisionAnswers')

const viewer = { id: 'u1' } as UserInfo

/** The card as the app mounts it: signed in, with a query cache of its own. */
function SecretCard(props: ComponentProps<typeof Card>) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
  )

  return createElement(
    QueryClientProvider,
    { client },
    createElement(CurrentUserContext.Provider, { value: viewer }, createElement(Card, props)),
  )
}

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

/** The card in a page, with a stand-in for this app's Vault, which records what it is asked. */
async function vaultCard(
  vault: {
    thisDeviceId?: string | null
    items?: string[]
    refuse?: () => boolean
  },
  props: Partial<ComponentProps<typeof Card>> = {},
) {
  const dom = new Window()
  const calls: unknown[][] = []
  const api = {
    vaultStatus: () => {
      calls.push(['status'])

      return Promise.resolve({
        thisDeviceId: vault.thisDeviceId === undefined ? 'd1' : vault.thisDeviceId,
        devices: [
          { id: 'd1', name: 'Laptop', state: 'enrolled', fingerprint: '' },
          { id: 'd2', name: 'Build box', state: 'enrolled', fingerprint: '' },
        ],
      })
    },
    vaultItems: () =>
      Promise.resolve(
        (vault.items ?? []).map((name) => ({ name, updatedAt: '', deviceIds: ['d1'] })),
      ),
    vaultSet: (...args: unknown[]) => {
      calls.push(['set', ...args])

      return vault.refuse?.() ? Promise.reject(new Error('offline')) : Promise.resolve()
    },
  }
  const values = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    HTMLInputElement: dom.HTMLInputElement,
    Element: dom.Element,
    Node: dom.Node,
    MutationObserver: dom.MutationObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    getComputedStyle: dom.getComputedStyle.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  Object.assign(dom, { api })
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const ctx: ConnectCardContextValue = {
    send: (text) => {
      calls.push(['send', text])

      return true
    },
    saveSecret: (name, value) => {
      calls.push(['runtime', name, value])

      return Promise.resolve(`/secrets/${name}`)
    },
  }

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
          ...props,
        }),
      ),
    ),
  )
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  // The input the checkbox acts through: a click on its box reaches it twice in happy-dom.
  const box = () =>
    container.querySelector('input[type="checkbox"]') as unknown as HTMLElement | null
  const submit = () =>
    ([...container.querySelectorAll('button')] as unknown as HTMLButtonElement[]).find(
      (item) => item.textContent === 'Send securely',
    )

  return {
    calls,
    box,
    submit,
    text: () => container.textContent ?? '',
    type: (selector: string, value: string) =>
      act(async () => {
        const input = container.querySelector(selector) as unknown as HTMLInputElement

        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          value,
        )
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
      }),
    tick: async () => {
      await act(async () => box()?.click())
      await settle()
    },
    send: async () => {
      await act(async () => submit()?.click())
      await settle()
    },
    close: async () => {
      await act(() => root.unmount())
      for (const [key, descriptor] of originals)
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
    },
  }
}

test('a secret is kept in the Vault only when ticked, and the Vault is not read before', async () => {
  const card = await vaultCard({})

  try {
    await card.type('input[type="password"]', 'fictional-value')
    await card.send()
    assert.deepEqual(
      card.calls.map(([call]) => call),
      ['runtime', 'send'],
    )
    assert.match(card.text(), /Saved on the runtime\./)
  } finally {
    await card.close()
  }
})

test('ticked, the secret is saved as a new item only this computer can read, then sent', async () => {
  const card = await vaultCard({})

  try {
    await card.type('input[type="password"]', 'fictional-value')
    await card.tick()
    assert.match(card.text(), /Anyone who can use a computer you share with can read this item\./)
    await card.send()
    assert.deepEqual(card.calls.slice(1), [
      ['runtime', 'CLOUDFLARE_TOKEN', 'fictional-value'],
      ['set', 'CLOUDFLARE_TOKEN', 'fictional-value', ['d1'], null],
      card.calls.at(-1),
    ])
    assert.equal(card.calls.at(-1)?.[0], 'send')
    // Neither the message nor the card that stays shows the value.
    assert.doesNotMatch(String(card.calls.at(-1)?.[1]), /fictional-value/)
    assert.match(card.text(), /Saved on the runtime and in your Vault\./)
  } finally {
    await card.close()
  }
})

test('a name the Vault already has must be changed before sending, so no item is replaced', async () => {
  const card = await vaultCard({ items: ['CLOUDFLARE_TOKEN'] })

  try {
    await card.type('input[type="password"]', 'fictional-value')
    await card.tick()
    assert.match(card.text(), /already has an item with this name/)
    assert.equal(card.submit()?.disabled, true)
    await card.type('label input[maxlength]', 'my key')
    assert.match(card.text(), /Use letters, numbers, dots, underscores or hyphens/)
    assert.equal(card.submit()?.disabled, true)
    await card.type('label input[maxlength]', 'cloudflare-2')
    assert.equal(card.submit()?.disabled, false)
    await card.send()
    assert.ok(card.calls.some(([call, name]) => call === 'set' && name === 'cloudflare-2'))
  } finally {
    await card.close()
  }
})

test('when the Vault refuses, the card says where the value is, and unticking sends it', async () => {
  const card = await vaultCard({ refuse: () => true })

  try {
    await card.type('input[type="password"]', 'fictional-value')
    await card.tick()
    await card.send()
    assert.match(
      card.text(),
      /The value is on the computer that asked for it, but it could not be saved to your Vault\./,
    )
    assert.ok(!card.calls.some(([call]) => call === 'send'))
    await card.tick()
    assert.doesNotMatch(card.text(), /could not be saved to your Vault/)
    await card.send()
    assert.ok(card.calls.some(([call]) => call === 'send'))
  } finally {
    await card.close()
  }
})

test('a computer outside the vault says so, and unticking still sends', async () => {
  const card = await vaultCard({ thisDeviceId: null })

  try {
    await card.type('input[type="password"]', 'fictional-value')
    await card.tick()
    assert.match(card.text(), /Add this computer to your vault in Settings/)
    assert.equal(card.submit()?.disabled, true)
    await card.tick()
    assert.equal(card.submit()?.disabled, false)
  } finally {
    await card.close()
  }
})

test('the Vault is not offered for a connector’s value, a website form, or where nobody can answer', async () => {
  for (const props of [
    { forConnector: true as const },
    { fields: [{ name: 'DOB', label: 'Date of birth' }], site: 'www.example.com' },
    { state: 'offline' as const },
  ]) {
    const card = await vaultCard({}, props)

    try {
      assert.equal(card.box(), null)
    } finally {
      await card.close()
    }
  }
})
