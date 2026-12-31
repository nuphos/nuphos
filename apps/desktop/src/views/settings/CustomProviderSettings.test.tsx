import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { RuntimeInstance } from '../../types/runtime'

// Run with: cd apps/desktop && bun test src/views/settings/CustomProviderSettings.test.tsx

// This Desktop's own state, as the main process broadcasts it after every change.
let local: Record<string, unknown> | null = null
const listeners = new Set<() => void>()

function broadcast(next: Record<string, unknown>) {
  local = next
  for (const listener of listeners) listener()
}

mock.module('../../hooks/useLocalRuntimeState', async () => {
  const { useSyncExternalStore } = await import('react')

  return {
    useLocalRuntimeState: () =>
      useSyncExternalStore(
        (listener: () => void) => {
          listeners.add(listener)

          return () => listeners.delete(listener)
        },
        () => local,
      ),
  }
})
mock.module('../../components/ui/toast', () => ({
  toast: { success: () => {}, apiError: () => {} },
}))

const { CustomProviderSettings } = await import('./CustomProviderSettings')

// What the main process answers a test or a save with, set per test.
let check: unknown = null
let refusal: Error | null = null
// What another computer answers for its agent's provider; undefined when it cannot.
let remote: Record<string, unknown> | null | undefined

const AGENT = { available: true, online: true, cli: { installed: true, loggedIn: true } }
const HERE = {
  userId: 'u1',
  deviceId: 'd1',
  agents: { 'claude-code': AGENT, codex: AGENT },
}

function codex(local: Partial<NonNullable<RuntimeInstance['local']>>): RuntimeInstance {
  return {
    id: 'local_u1_d1_codex',
    provider: 'codex',
    label: 'Codex',
    kind: 'local',
    local: { ownerUserId: 'u1', deviceId: 'd1', deviceLabel: 'Studio Mac', ...local },
  } as RuntimeInstance
}

/** Lets another computer's answer arrive. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

async function render(instance: RuntimeInstance, takesOne = true) {
  const dom = new Window()
  const calls: unknown[][] = []

  Object.assign(dom, {
    api: {
      boxCustomProvider: async (...args: unknown[]) => {
        calls.push(['read', ...args])
        if (remote === undefined) throw new Error('HTTP 404')

        return remote
      },
      boxCheckCustomProvider: async (...args: unknown[]) => {
        calls.push(['check', ...args])

        return check
      },
      boxSetCustomProvider: async (...args: unknown[]) => {
        calls.push(['save', ...args])
        const { apiKey, ...value } = (args[3] ?? {}) as { apiKey?: string }

        remote = args[3] ? { ...value, hasKey: Boolean(apiKey) } : null
      },
      localRuntimeCheckCustomProvider: async (provider: string, value: unknown) => {
        calls.push(['check', provider, value])

        return check
      },
      localRuntimeSetCustomProvider: async (provider: string, value: unknown) => {
        calls.push([provider, value])
        if (refusal) throw refusal
        broadcast({
          ...local,
          customProviders: value ? { [provider]: { ...(value as object), apiKey: undefined } } : {},
        })

        return local
      },
    },
  })
  for (const [key, value] of Object.entries({
    window: dom,
    document: dom.document,
    Event: dom.Event,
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
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(CustomProviderSettings, { teamId: 't1', instance, remote: takesOne }),
      ),
    ),
  )
  await settle()

  return { dom, container, calls, unmount: () => act(() => root.unmount()) }
}

const button = (container: { querySelectorAll: (s: string) => Iterable<unknown> }, name: string) =>
  [...(container.querySelectorAll('button') as Iterable<HTMLButtonElement>)].find(
    (candidate) => candidate.textContent === name,
  )

function type(dom: Window, input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set

  setter?.call(input, value)
  input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
}

test('this computer’s own Codex sets up, shows and removes its custom provider', async () => {
  broadcast(HERE)
  const { dom, container, calls, unmount } = await render(codex({}))

  try {
    assert.ok(container.textContent?.includes('Custom provider'))
    await act(async () => button(container, 'Set up')?.click())
    const baseUrl = container.querySelector('input[type="url"]') as unknown as HTMLInputElement
    const apiKey = container.querySelector('input[type="password"]') as unknown as HTMLInputElement
    const models = container.querySelector('textarea') as unknown as HTMLTextAreaElement

    await act(async () => {
      type(dom, baseUrl, 'https://gateway.example.com/v1')
      type(dom, apiKey, 'sk-fictional')
      type(dom, models, 'model-a\nmodel-b')
    })
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as never)
    })
    assert.deepEqual(calls, [
      [
        'codex',
        {
          baseUrl: 'https://gateway.example.com/v1',
          models: ['model-a', 'model-b'],
          apiKey: 'sk-fictional',
        },
      ],
    ])
    // Saved: the row now reads the broadcast state.
    assert.ok(container.textContent?.includes('gateway.example.com · model-a, model-b'))
    await act(async () => button(container, 'Remove')?.click())
    assert.deepEqual(calls[1], ['codex', null])
    assert.ok(button(container, 'Set up'))
  } finally {
    await unmount()
  }
})

test('Antigravity takes the Gemini API’s base URL and key, and no model IDs', async () => {
  broadcast({ ...HERE, agents: { antigravity: AGENT } })
  const instance = { ...codex({}), id: 'local_u1_d1_antigravity', provider: 'antigravity' }
  const { dom, container, calls, unmount } = await render(instance as RuntimeInstance)

  try {
    await act(async () => button(container, 'Set up')?.click())
    const baseUrl = container.querySelector('input[type="url"]') as unknown as HTMLInputElement

    assert.equal(baseUrl.placeholder, 'https://generativelanguage.googleapis.com')
    assert.equal(container.querySelector('textarea'), null)
    await act(async () => {
      type(dom, baseUrl, 'https://gateway.example.com/gemini')
      type(
        dom,
        container.querySelector('input[type="password"]') as unknown as HTMLInputElement,
        'gm-fictional',
      )
    })
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as never)
    })
    assert.deepEqual(calls, [
      [
        'antigravity',
        { baseUrl: 'https://gateway.example.com/gemini', models: [], apiKey: 'gm-fictional' },
      ],
    ])
  } finally {
    await unmount()
  }
})

test('Antigravity on Google Cloud shows its project, asks for gcloud, and saves without a key', async () => {
  const cloud = { baseUrl: '', models: [], type: 'google-cloud', project: 'my-project' }

  broadcast({
    ...HERE,
    agents: {
      antigravity: {
        ...AGENT,
        cli: { installed: true, loggedIn: false, customProvider: 'aiplatform.googleapis.com' },
      },
    },
    customProviders: { antigravity: { ...cloud, location: 'global' } },
  })
  const instance = { ...codex({}), id: 'local_u1_d1_antigravity', provider: 'antigravity' }
  const { dom, container, calls, unmount } = await render(instance as RuntimeInstance)

  try {
    assert.ok(container.textContent?.includes('Google Cloud · my-project · global'))
    assert.ok(
      container
        .querySelector('[role="alert"]')
        ?.textContent?.includes('gcloud auth application-default login'),
    )
    await act(async () => button(container, 'Edit')?.click())
    assert.equal(container.querySelector('input[type="password"]'), null)
    assert.equal(button(container, 'Test connection'), undefined)
    const field = (placeholder: string) =>
      container.querySelector(`input[placeholder="${placeholder}"]`) as unknown as HTMLInputElement
    const location = field('global')

    assert.equal(field('my-project').value, 'my-project')
    await act(async () => type(dom, location, 'us-central1'))
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as never)
    })
    assert.deepEqual(calls, [['antigravity', { ...cloud, location: 'us-central1' }]])
  } finally {
    await unmount()
  }
})

test('a saved provider whose key cannot be read says so', async () => {
  broadcast({
    ...HERE,
    agents: {
      ...HERE.agents,
      codex: { ...AGENT, cli: { installed: true, loggedIn: false, customProvider: 'gw.example' } },
    },
    customProviders: { codex: { baseUrl: 'https://gw.example', models: [] } },
  })
  const { container, unmount } = await render(codex({}))

  try {
    assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('API key'))
  } finally {
    await unmount()
  }
})

test('a runtime this computer does not list has one only once its own computer answers', async () => {
  broadcast(HERE)
  remote = undefined
  for (const instance of [
    codex({ deviceId: 'elsewhere' }),
    codex({ ownerUserId: 'someone-else' }),
    codex({ instanceId: 'second' }),
    { ...codex({}), provider: 'opencode' } as RuntimeInstance,
    { ...codex({}), local: undefined, kind: 'development' } as RuntimeInstance,
  ]) {
    const { container, unmount } = await render(instance)

    assert.equal(container.textContent, '', JSON.stringify(instance.local ?? instance.kind))
    await unmount()
  }
})

test('the form checks the URL as it is typed, tests it, and keeps a refusal in place', async () => {
  broadcast({
    ...HERE,
    customProviders: { codex: { baseUrl: 'https://gw.example/v1', models: [] } },
  })
  const { dom, container, calls, unmount } = await render(codex({}))
  const submit = () =>
    container
      .querySelector('form')
      ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as never)

  try {
    await act(async () => button(container, 'Edit')?.click())
    // The saved key is not a field until it is replaced.
    assert.equal(container.querySelector('input[type="password"]'), null)
    assert.ok(container.textContent?.includes('•••• saved'))
    const baseUrl = container.querySelector('input[type="url"]') as unknown as HTMLInputElement

    await act(async () => type(dom, baseUrl, 'http://gw.example/v1'))
    assert.ok(container.textContent?.includes('The base URL must use https://'))
    assert.equal(button(container, 'Test connection')?.disabled, true)
    await act(async () => type(dom, baseUrl, 'https://gw.example/v1'))
    check = { host: 'gw.example', reached: false }
    await act(async () => button(container, 'Test connection')?.click())
    assert.deepEqual(calls.at(-1), [
      'check',
      'codex',
      { baseUrl: 'https://gw.example/v1', models: [] },
    ])
    assert.ok(container.textContent?.includes('Couldn’t reach gw.example within 10 s'))
    assert.ok(button(container, 'Save anyway'))
    check = {
      host: 'gw.example',
      reached: true,
      ms: 212,
      failure: { reason: 'api', request: 'POST /responses → 404 Not Found' },
    }
    await act(async () => button(container, 'Test connection')?.click())
    assert.ok(container.textContent?.includes('Reached gw.example in 212 ms'))
    assert.ok(container.querySelector('pre')?.textContent?.includes('404 Not Found'))
    const request = 'POST /responses → 302 Found → https://other.example'

    check = { ...check, failure: { reason: 'redirect', request } }
    await act(async () => button(container, 'Test connection')?.click())
    assert.ok(container.textContent?.includes('This URL redirects to another address.'))
    assert.equal(container.textContent?.includes('Key accepted'), false)
    assert.equal(container.querySelector('pre')?.textContent, request)
    refusal = Object.assign(new Error('No credential store.'), {
      code: 'custom_provider_not_saved',
    })
    await act(async () => submit())
    assert.ok(container.querySelector('[role="alert"]')?.textContent?.includes('credential store'))
  } finally {
    refusal = null
    await unmount()
  }
})

test('a redirect from an Azure resource points at the resource name, not a base URL', async () => {
  const baseUrl = 'https://acme-openai.openai.azure.com'

  broadcast({
    ...HERE,
    customProviders: { codex: { baseUrl, models: ['gpt-deployment'], type: 'azure' } },
  })
  const { container, unmount } = await render(codex({}))

  try {
    await act(async () => button(container, 'Edit')?.click())
    check = {
      host: 'acme-openai.openai.azure.com',
      reached: true,
      ms: 212,
      failure: { reason: 'redirect', request: 'GET /openai/v1/models → 302 Found' },
    }
    await act(async () => button(container, 'Test connection')?.click())
    assert.ok(
      container.textContent?.includes(
        'This resource redirects to another address. Check the resource name.',
      ),
    )
    assert.equal(container.textContent?.includes('This URL redirects'), false)
  } finally {
    await unmount()
  }
})

test('an agent on another computer is read, tested and saved through its own computer', async () => {
  broadcast(HERE)
  remote = null
  check = { host: 'gw.example', reached: true, ms: 80 }
  const box = codex({ deviceId: 'box', instanceId: 'i2', online: true })
  const { dom, container, calls, unmount } = await render(box)
  const input = (selector: string) =>
    container.querySelector(selector) as unknown as HTMLInputElement
  const value = { baseUrl: 'https://gw.example/v1', models: ['model-a'], apiKey: 'sk-fictional' }

  try {
    await act(async () => button(container, 'Set up')?.click())
    await act(async () => {
      type(dom, input('input[type="url"]'), value.baseUrl)
      type(dom, input('input[type="password"]'), value.apiKey)
      type(dom, input('textarea'), 'model-a')
    })
    await act(async () => button(container, 'Test connection')?.click())
    assert.ok(container.textContent?.includes('Reached gw.example'))
    await act(async () => {
      container
        .querySelector('form')
        ?.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }) as never)
    })
    await settle()
    // Saved there, then read back from there.
    assert.deepEqual(calls, [
      ['read', 'box', 't1', 'i2'],
      ['check', 'box', 't1', 'i2', value],
      ['save', 'box', 't1', 'i2', value],
      ['read', 'box', 't1', 'i2'],
    ])
    assert.ok(container.textContent?.includes('gw.example · model-a'))
    await act(async () => button(container, 'Remove')?.click())
    await settle()
    assert.deepEqual(calls[4], ['save', 'box', 't1', 'i2', null])
    assert.ok(button(container, 'Set up'))
  } finally {
    await unmount()
  }
})

test('another computer that takes none from here is not asked', async () => {
  broadcast(HERE)
  remote = null
  const { container, calls, unmount } = await render(codex({ deviceId: 'box' }), false)

  assert.equal(container.textContent, '')
  assert.deepEqual(calls, [])
  await unmount()
})
