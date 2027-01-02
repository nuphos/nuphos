import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { LocalRuntimeState } from '../../api'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/BoxAgentSetup.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { title: string; children: ReactNode; footer: ReactNode }) =>
    createElement(
      'div',
      { role: 'dialog', 'aria-label': props.title },
      props.children,
      props.footer,
    ),
}))

mock.module('../../hooks/useThisComputer', () => ({
  useThisComputer: () => ({ userId: 'u1', deviceId: 'd1' }),
}))

let local: LocalRuntimeState | null = null

mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => local }))

// A native select stands in for the app's, which happy-dom cannot open.
mock.module('../../components/ui/select', () => ({
  AppSelect: (props: {
    ariaLabel: string
    value: string
    options: { value: string; label: string }[]
    onValueChange: (value: string) => void
  }) =>
    createElement(
      'select',
      {
        'aria-label': props.ariaLabel,
        value: props.value,
        onChange: (event: { target: { value: string } }) => props.onValueChange(event.target.value),
      },
      props.options.map((option) =>
        createElement('option', { key: option.value, value: option.value }, option.label),
      ),
    ),
}))

const dom = new Window()
const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
browser.Event = dom.Event
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
const calls = {
  saved: [] as unknown[][],
  removed: [] as string[],
  logins: 0,
  created: [] as unknown[][],
  adopted: [] as string[],
  cancelled: 0,
}
let saveError: Error | null = null
let loginState = 'connected'

Object.assign(dom, {
  api: {
    localRuntimeSetCustomProvider: async (...args: unknown[]) => {
      calls.saved.push(args)
      if (saveError) throw saveError

      return {}
    },
    boxSetCustomProvider: async (...args: unknown[]) => {
      calls.saved.push(args)
    },
    boxRemoveAgent: async (_deviceId: string, _teamId: string, instanceId: string) => {
      calls.removed.push(instanceId)
    },
    boxCreateAgent: async (...args: unknown[]) => {
      calls.created.push(args)

      return { runtimeId: 'rt1', instanceId: 'i1', provider: args[2], label: 'Cursor' }
    },
    // OpenCode's free models, or a runtime already signed in, finish with no prompt.
    atlasStartRuntimeLogin: async () => {
      calls.logins += 1

      return { attemptId: 'a', state: loginState, authorizationUrl: 'https://auth.example.com/' }
    },
    atlasCancelRuntimeLogin: async () => {
      calls.cancelled += 1
    },
    localRuntimeAdopt: async (provider: string) => {
      calls.adopted.push(provider)
    },
  },
})

const { BoxAgentSetup } = await import('./BoxAgentSetup')
const { createRoot } = await import('react-dom/client')

/** The first step as `AddAccountDialog` leaves it once a CLI and computer are chosen. */
const chosen = { picker: null, blocked: false, onStart: () => {} }

test('a runtime that is set up says it is ready until Done', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const done: (string | null)[] = []

  try {
    await act(() =>
      root.render(
        createElement(BoxAgentSetup, {
          ...chosen,
          teamId: 't1',
          device: { deviceId: 'd1', label: 'Atlas Studio' },
          provider: 'cursor',
          agents: [],
          onDone: (runtimeId: string | null) => done.push(runtimeId),
        } as unknown as Parameters<typeof BoxAgentSetup>[0]),
      ),
    )
    const form = container.querySelector('form')

    assert.ok(form)
    await act(async () => {
      form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    const text = container.textContent ?? ''

    assert.equal(
      container.querySelector('[role="dialog"]')?.getAttribute('aria-label'),
      'Cursor account added',
    )
    assert.match(text, /Cursor is ready on Atlas Studio/)
    assert.match(text, /Bots and tasks can now run on it\./)
    assert.deepEqual(done, [])

    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Done')

    assert.ok(button)
    await act(() => button.click())
    assert.deepEqual(done, ['rt1'])
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

/** Types into a controlled field as a person would, so React sees the change. */
function type(field: Element, value: string) {
  const proto = Object.getPrototypeOf(field) as object
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set

  setter?.call(field, value)
  field.dispatchEvent(
    new dom.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
  )
}

async function addOpenCode(container: HTMLElement, provider = 'opencode', device = {}) {
  const root = createRoot(container)

  await act(() =>
    root.render(
      createElement(BoxAgentSetup, {
        ...chosen,
        teamId: 't1',
        device: { deviceId: 'd1', ownerUserId: 'u1', label: 'Atlas Studio', ...device },
        provider,
        agents: [],
        onDone: () => {},
      } as unknown as Parameters<typeof BoxAgentSetup>[0]),
    ),
  )
  await act(() => type(container.querySelector('select[aria-label="Provider"]')!, 'openai'))
  await act(() => type(container.querySelector('input[type="url"]')!, 'http://127.0.0.1:4000/v1'))
  await act(() => type(container.querySelector('textarea')!, 'llama3\nqwen3'))
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })

  return root
}

test('one added on another computer that takes a custom provider saves it there', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  calls.saved = []
  calls.logins = 0
  const root = await addOpenCode(container, 'opencode', {
    deviceId: 'box',
    customProviders: ['claude-code', 'codex', 'opencode'],
  })

  try {
    assert.deepEqual(calls.saved, [
      ['box', 't1', 'i1', { baseUrl: 'http://127.0.0.1:4000/v1', models: ['llama3', 'qwen3'] }],
    ])
    assert.equal(calls.logins, 0)
    assert.match(container.textContent ?? '', /OpenCode is ready on Atlas Studio/)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('an OpenCode here with its own provider saves it and skips the sign-in', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  calls.saved = []
  calls.removed = []
  calls.logins = 0
  saveError = null
  const root = await addOpenCode(container)

  try {
    assert.deepEqual(calls.saved, [
      ['opencode', { baseUrl: 'http://127.0.0.1:4000/v1', models: ['llama3', 'qwen3'] }, 'i1'],
    ])
    assert.equal(calls.logins, 0)
    assert.match(container.textContent ?? '', /OpenCode is ready on Atlas Studio/)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('a provider that is not saved removes the runtime and says why', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  calls.saved = []
  calls.removed = []
  saveError = new Error('No secure credential store')
  const root = await addOpenCode(container)

  try {
    assert.equal(calls.saved.length, 1)
    assert.deepEqual(calls.removed, ['i1'])
    assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /credential store/)
    assert.ok(container.querySelector('form'))
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('a Codex or Claude Code here saves its own provider too; Azure is not one of Claude Code’s', async () => {
  for (const provider of ['codex', 'claude-code']) {
    const container = dom.document.createElement('div') as unknown as HTMLElement

    dom.document.body.append(container as never)
    calls.saved = []
    calls.logins = 0
    saveError = null
    const root = await addOpenCode(container, provider)

    try {
      assert.deepEqual(calls.saved, [
        [provider, { baseUrl: 'http://127.0.0.1:4000/v1', models: ['llama3', 'qwen3'] }, 'i1'],
      ])
      assert.equal(calls.logins, 0)
    } finally {
      await act(() => root.unmount())
      container.remove()
    }
  }
  const container = dom.document.createElement('div') as unknown as HTMLElement
  const root = createRoot(container)

  dom.document.body.append(container as never)
  await act(() =>
    root.render(
      createElement(BoxAgentSetup, {
        ...chosen,
        teamId: 't1',
        device: { deviceId: 'd1', ownerUserId: 'u1', label: 'Atlas Studio' },
        provider: 'claude-code',
        agents: [],
        onDone: () => {},
      } as unknown as Parameters<typeof BoxAgentSetup>[0]),
    ),
  )
  const options = new Set(
    [...container.querySelectorAll('select[aria-label="Provider"] option')].map(
      (option) => (option as HTMLOptionElement).value,
    ),
  )

  assert.ok(options.has('openai'))
  assert.ok(!options.has('azure'))
  await act(() => root.unmount())
  container.remove()
})

test('a new Antigravity asks for its name like any runtime, and leaving its sign-in removes it', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement
  const root = createRoot(container)
  const done: (string | null)[] = []
  // One Antigravity is signed in already: the second gets a name of its own.
  const signedIn = { provider: 'antigravity', kind: 'local', local: { agentLabel: 'Antigravity' } }

  dom.document.body.append(container as never)
  calls.created = []
  calls.removed = []
  calls.cancelled = 0
  loginState = 'awaiting_authorization'
  try {
    await act(async () => {
      root.render(
        createElement(BoxAgentSetup, {
          ...chosen,
          teamId: 't1',
          device: { deviceId: 'd1', ownerUserId: 'u1', label: 'Atlas Studio' },
          provider: 'antigravity',
          agents: [signedIn],
          onDone: (runtimeId: string | null) => done.push(runtimeId),
        } as unknown as Parameters<typeof BoxAgentSetup>[0]),
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    assert.deepEqual(calls.created, [], 'nothing is added before the name is chosen')
    const field = container.querySelector('input[aria-label="Runtime name"]') as HTMLInputElement

    assert.ok(field, 'Antigravity asks for a name')
    assert.equal(field.value, 'Antigravity 2')
    const form = container.querySelector('form')

    assert.ok(form)
    await act(async () => {
      form.dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    assert.deepEqual(calls.created, [['d1', 't1', 'antigravity', 'Antigravity 2']])

    const cancel = [...container.querySelectorAll('button')].find((b) =>
      ['Cancel sign-in', 'Close'].includes(b.textContent ?? ''),
    )

    assert.ok(cancel)
    await act(async () => {
      cancel.click()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    assert.deepEqual(calls.removed, ['i1'], 'the unfinished Antigravity is not left behind')
    assert.deepEqual(done, [null])
  } finally {
    loginState = 'connected'
    await act(() => root.unmount())
    container.remove()
  }
})

test("a new Codex here may take this computer's own sign-in, which lists that agent again instead (#6501)", async () => {
  const cli = { installed: true, loggedIn: true }
  const own = "Use this computer's sign-in"
  /** Adds a Codex up to its sign-in, and the methods it offers there. */
  const signIn = async (adopted: boolean, ownerUserId = 'u1') => {
    const container = dom.document.createElement('div') as unknown as HTMLElement
    const root = createRoot(container)
    const done: (string | null)[] = []

    dom.document.body.append(container as never)
    local = {
      agents: { codex: { adopted, adoptable: !adopted, cli } },
    } as unknown as LocalRuntimeState
    await act(() =>
      root.render(
        createElement(BoxAgentSetup, {
          ...chosen,
          teamId: 't1',
          device: { deviceId: 'd1', ownerUserId, label: 'Atlas Studio' },
          provider: 'codex',
          agents: [],
          onDone: (runtimeId: string | null) => done.push(runtimeId),
        } as unknown as Parameters<typeof BoxAgentSetup>[0]),
      ),
    )
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    // The started step keeps its check a moment before the sign-in shows.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
    const button = (name: string) =>
      [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(name))
    const close = async () => {
      await act(() => root.unmount())
      container.remove()
    }

    return { container, done, button, close }
  }

  loginState = 'awaiting_authorization'
  calls.removed = []
  calls.adopted = []
  calls.cancelled = 0
  try {
    for (const [adopted, owner, why] of [
      [true, 'u1', 'an agent already uses the sign-in'],
      [false, 'u2', 'another computer’s sign-in'],
    ] as const) {
      const view = await signIn(adopted, owner)

      assert.match(view.container.textContent ?? '', /Select login method:/)
      assert.equal(view.button(own), undefined, why)
      await view.close()
    }

    const view = await signIn(false)

    try {
      const methods = [...view.container.querySelectorAll('button')].map((b) => b.textContent)

      assert.ok(
        methods.some((text) => text?.startsWith('ChatGPT account')),
        'beside the others',
      )
      await act(async () => {
        view.button(own)!.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
      })
      assert.deepEqual(calls.adopted, ['codex'])
      assert.equal(calls.cancelled, 1, 'the new runtime’s sign-in is cancelled')
      assert.deepEqual(calls.removed, ['i1'], 'the new runtime is not left behind')
      assert.match(view.container.textContent ?? '', /Codex is ready on Atlas Studio/)
      await act(() => view.button('Done')!.click())
      assert.deepEqual(view.done, [null])
    } finally {
      await view.close()
    }
  } finally {
    loginState = 'connected'
    local = null
  }
})

test("a new CodeBuddy here may take this computer's own sign-in, though it has no other method", async () => {
  const own = "Use this computer's sign-in"
  /** Adds a CodeBuddy up to its sign-in, with its own agent listed or not. */
  const signIn = async (adopted: boolean) => {
    const container = dom.document.createElement('div') as unknown as HTMLElement
    const root = createRoot(container)

    dom.document.body.append(container as never)
    local = {
      agents: { codebuddy: { adopted, adoptable: !adopted } },
    } as unknown as LocalRuntimeState
    await act(() =>
      root.render(
        createElement(BoxAgentSetup, {
          ...chosen,
          teamId: 't1',
          device: { deviceId: 'd1', ownerUserId: 'u1', label: 'Atlas Studio' },
          provider: 'codebuddy',
          agents: [],
          onDone: () => {},
        } as unknown as Parameters<typeof BoxAgentSetup>[0]),
      ),
    )
    await submit(container)

    return {
      container,
      button: [...container.querySelectorAll('button')].find((b) => b.textContent === own),
      close: async () => {
        await act(() => root.unmount())
        container.remove()
      },
    }
  }

  loginState = 'awaiting_authorization'
  calls.removed = []
  calls.adopted = []
  try {
    const listed = await signIn(true)

    assert.equal(listed.button, undefined, 'an agent already uses the sign-in')
    await listed.close()

    const view = await signIn(false)

    try {
      assert.ok(view.button, 'offered beside the browser sign-in')
      assert.deepEqual(calls.adopted, [], 'never taken without a click')
      await act(async () => {
        view.button!.click()
        await new Promise((resolve) => setTimeout(resolve, 50))
      })
      assert.deepEqual(calls.adopted, ['codebuddy'])
      assert.deepEqual(calls.removed, ['i1'], 'the new runtime is not left behind')
      assert.match(view.container.textContent ?? '', /CodeBuddy is ready on Atlas Studio/)
    } finally {
      await view.close()
    }
  } finally {
    loginState = 'connected'
    local = null
  }
})

async function openAntigravity(container: HTMLElement) {
  const root = createRoot(container)

  await act(() =>
    root.render(
      createElement(BoxAgentSetup, {
        ...chosen,
        teamId: 't1',
        device: { deviceId: 'd1', ownerUserId: 'u1', label: 'Atlas Studio' },
        provider: 'antigravity',
        agents: [],
        onDone: () => {},
      } as unknown as Parameters<typeof BoxAgentSetup>[0]),
    ),
  )
  const kinds = [...container.querySelectorAll('select[aria-label="Provider"] option')].map(
    (option) => (option as HTMLOptionElement).value,
  )

  assert.deepEqual(
    kinds,
    ['none', 'openai', 'google-cloud'],
    'all three sign-ins on the first step',
  )
  calls.saved = []
  calls.logins = 0
  saveError = null

  return root
}

async function submit(container: HTMLElement) {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
}

test('a first Antigravity here takes a Gemini API key without existing first', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  const root = await openAntigravity(container)

  try {
    await act(() => type(container.querySelector('select[aria-label="Provider"]')!, 'openai'))
    await act(() => type(container.querySelector('input[type="url"]')!, 'https://gw.example.com'))
    await act(() => type(container.querySelector('input[type="password"]')!, 'fake-key'))
    await submit(container)
    assert.deepEqual(calls.saved, [
      ['antigravity', { baseUrl: 'https://gw.example.com', models: [], apiKey: 'fake-key' }, 'i1'],
    ])
    assert.equal(calls.logins, 0)
    assert.match(container.textContent ?? '', /Antigravity is ready on Atlas Studio/)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})

test('a first Antigravity here takes Google Cloud without existing first', async () => {
  const container = dom.document.createElement('div') as unknown as HTMLElement

  dom.document.body.append(container as never)
  const root = await openAntigravity(container)

  try {
    await act(() => type(container.querySelector('select[aria-label="Provider"]')!, 'google-cloud'))
    await act(() =>
      type(container.querySelector('input[placeholder="my-project"]')!, 'demo-project'),
    )
    await submit(container)
    assert.deepEqual(calls.saved, [
      [
        'antigravity',
        {
          baseUrl: '',
          models: [],
          type: 'google-cloud',
          project: 'demo-project',
          location: 'global',
        },
        'i1',
      ],
    ])
    assert.equal(calls.logins, 0)
  } finally {
    await act(() => root.unmount())
    container.remove()
  }
})
