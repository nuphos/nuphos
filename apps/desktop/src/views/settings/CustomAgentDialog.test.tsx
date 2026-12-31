import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentDevice, LocalRuntimeState } from '../../api'
import type { ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/settings/CustomAgentDialog.test.tsx

mock.module('../../components/Modal', () => ({
  Modal: (props: { children: ReactNode }) => createElement('div', null, props.children),
}))

let local: Partial<LocalRuntimeState> | null = {}

mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => local }))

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

const calls: unknown[] = []

Object.assign(dom, {
  api: {
    localRuntimeAllowRemoteCustomAgent: async (allowed: boolean) => {
      calls.push(allowed)

      return {}
    },
    boxSetCustomAgent: async (...args: unknown[]) => {
      calls.push(args)
    },
    localRuntimeSetCustomAgent: async () => {
      calls.push('saved')

      return {}
    },
  },
})

const { CustomAgentDialog } = await import('./CustomAgentDialog')
const { createRoot } = await import('react-dom/client')

test('adding from other devices is off until its owner turns it on, without saving the form', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = () => act(() => root.render(createElement(CustomAgentDialog, { onClose() {} })))
  const toggle = () => container.querySelector('[role="switch"]') as unknown as HTMLElement

  try {
    await render()
    assert.equal(toggle().getAttribute('aria-checked'), 'false')
    await act(async () => toggle().click())
    local = { customAgentRemote: true }
    await render()
    assert.equal(toggle().getAttribute('aria-checked'), 'true')
    await act(async () => toggle().click())
    assert.deepEqual(calls, [true, false])
  } finally {
    await act(() => root.unmount())
  }
})

test('another computer says how to allow it there, then takes a program without showing this one’s', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const render = (device: Partial<AgentDevice>) =>
    act(() =>
      root.render(
        createElement(CustomAgentDialog, {
          other: {
            device: { deviceId: 'box-1', label: 'Build Box', ...device } as AgentDevice,
            teamId: 'team-1',
          },
          onClose() {},
        }),
      ),
    )

  calls.length = 0
  local = { customAgent: { command: '/mine', args: [], env: { KEY: 'mine' } } }
  try {
    await render({})
    assert.match(container.textContent, /nuphos agent --allow-custom-acp on/)
    assert.equal(container.querySelector('form'), null)
    await render({ app: { version: '1.0.0' } })
    assert.match(container.textContent, /open Nuphos on Build Box/)
    assert.equal(container.querySelector('form'), null)

    await render({ customAgentRemote: true })
    assert.equal(container.querySelector('[role="switch"]'), null)
    assert.match(container.textContent, /People who can use this computer can read these values\./)
    const [command, args, env] = [...container.querySelectorAll('input, textarea')] as unknown as [
      HTMLInputElement,
      HTMLTextAreaElement,
      HTMLTextAreaElement,
    ]
    const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
      act(async () => {
        const proto = Object.getPrototypeOf(field) as object

        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value)
        field.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
      })

    assert.equal(command.value, '')
    assert.equal(env.value, '')
    await type(command, '/opt/agent')
    await type(args, '--acp')
    await type(env, 'KEY=a=b')
    await act(async () => {
      container
        .querySelector('form')!
        .dispatchEvent(new dom.Event('submit', { bubbles: true, cancelable: true }))
    })
    assert.deepEqual(calls, [
      ['box-1', 'team-1', { command: '/opt/agent', args: ['--acp'], env: { KEY: 'a=b' } }],
    ])
  } finally {
    await act(() => root.unmount())
  }
})
