import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentDevice, LocalRuntimeState } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

// Each rendered item's click, in menu order.
let clicks: (() => void)[] = []

mock.module('../../components/ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('ul', null, children),
  MenuItem: ({
    children,
    disabled,
    onClick,
  }: {
    children: ReactNode
    disabled?: boolean
    onClick: () => void
  }) => {
    clicks.push(onClick)

    return createElement('li', { 'aria-disabled': disabled ? 'true' : undefined }, children)
  },
}))

const calls: string[] = []

let local: LocalRuntimeState | null = null

mock.module('../../hooks/useLocalRuntimeState', () => ({ useLocalRuntimeState: () => local }))

const { NewAgentMenu } = await import('./BoxParts')

const agent = (provider: RuntimeInstance['provider'], signedIn: boolean) =>
  ({ id: provider, provider, local: { signedIn } }) as RuntimeInstance

function items(agents: RuntimeInstance[], here = false) {
  clicks = []
  const html = renderToStaticMarkup(
    createElement(NewAgentMenu, {
      device: { label: 'Studio' } as AgentDevice,
      agents,
      busy: false,
      here,
      onAdd: (provider) => calls.push(`add ${provider}`),
    }),
  )

  return [...html.matchAll(/<li( aria-disabled="true")?>(.*?)<\/li>/g)].map(
    ([, disabled, row], at) => ({
      // Text only: every other piece of a row split on tag brackets is markup.
      text: row!
        .split(/[<>]/)
        .filter((_, index) => index % 2 === 0)
        .join('')
        .replaceAll('&#x27;', "'"),
      disabled: Boolean(disabled),
      click: clicks[at],
    }),
  )
}

const shown = (rows: ReturnType<typeof items>) =>
  rows.map(({ text, disabled }) => ({ text, disabled }))

test('a computer without Antigravity offers to install it', () => {
  const rows = items([agent('codex', true)])

  assert.ok(rows.some((row) => row.text === 'Codex'))
  assert.equal(
    rows.find((row) => row.text.includes('Antigravity'))?.text,
    'Antigravity',
    'A computer without Antigravity cannot add it',
  )
  assert.equal(rows.filter((row) => row.disabled).length, 0)
})

test('a signed-in Antigravity can still be added again, for another account', () => {
  const rows = items([agent('antigravity', true)])

  assert.deepEqual(
    shown(rows).find((row) => row.text.includes('Antigravity')),
    { text: 'Antigravity', disabled: false },
  )
})

test('a signed-out Antigravity is offered to sign in', () => {
  const rows = items([agent('antigravity', false)])

  assert.deepEqual(
    shown(rows).find((row) => row.text.includes('Antigravity')),
    { text: 'Sign in to Antigravity', disabled: false },
  )
})

test('the custom ACP item is offered on this computer only', () => {
  assert.ok(items([], true).some((row) => row.text === 'Custom ACP'))
  assert.ok(!items([], false).some((row) => row.text === 'Custom ACP'))
})

test("this computer's signed-in CLI that no agent uses is listed again from its one item (#6501)", () => {
  const cli = { installed: true, loggedIn: true }

  local = {
    agents: { 'claude-code': { adopted: false, cli }, codex: { adopted: true, cli } },
  } as unknown as LocalRuntimeState
  // The Desktop bridge behind the app's api, set once the modules have loaded.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      api: {
        localRuntimeAdopt: async (provider: string) => {
          calls.push(`adopt ${provider}`)
        },
      },
    },
  })
  const pick = (name: string, here: boolean) => {
    const rows = items([agent('codex', true)], here)

    assert.equal(rows.filter((row) => row.text.includes(name)).length, 1, `one ${name} item`)
    calls.length = 0
    rows.find((row) => row.text === name)?.click?.()

    return [...calls]
  }

  assert.deepEqual(pick('Claude Code', true), ['adopt claude-code'])
  assert.deepEqual(pick('Codex', true), ['add codex'], 'a Codex in use is added as another one')
  assert.deepEqual(pick('Claude Code', false), ['add claude-code'], 'another computer adds one')
  local = null
  if (before) Object.defineProperty(globalThis, 'window', before)
  else Reflect.deleteProperty(globalThis, 'window')
})
