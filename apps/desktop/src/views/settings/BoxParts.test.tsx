import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance } from '../../types/runtime'
import type { ReactNode } from 'react'

mock.module('../../components/ui/menu', () => ({
  Menu: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  MenuTrigger: ({ children }: { children: ReactNode }) => createElement('button', null, children),
  MenuContent: ({ children }: { children: ReactNode }) => createElement('ul', null, children),
  MenuItem: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) =>
    createElement('li', { 'aria-disabled': disabled ? 'true' : undefined }, children),
}))

const { NewAgentMenu, RuntimesMenu } = await import('./BoxParts')

const agent = (provider: RuntimeInstance['provider'], signedIn: boolean) =>
  ({ id: provider, provider, local: { signedIn } }) as RuntimeInstance

function items(agents: RuntimeInstance[], here = false) {
  const html = renderToStaticMarkup(
    createElement(NewAgentMenu, {
      device: { label: 'Studio' } as AgentDevice,
      agents,
      busy: false,
      here,
      onAdd: () => {},
    }),
  )

  return [...html.matchAll(/<li( aria-disabled="true")?>(.*?)<\/li>/g)].map(
    ([, disabled, row]) => ({
      // Text only: every other piece of a row split on tag brackets is markup.
      text: row!
        .split(/[<>]/)
        .filter((_, index) => index % 2 === 0)
        .join(''),
      disabled: Boolean(disabled),
    }),
  )
}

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
    rows.find((row) => row.text.includes('Antigravity')),
    { text: 'Antigravity', disabled: false },
  )
})

test('a signed-out Antigravity is offered to sign in', () => {
  const rows = items([agent('antigravity', false)])

  assert.deepEqual(
    rows.find((row) => row.text.includes('Antigravity')),
    { text: 'Sign in to Antigravity', disabled: false },
  )
})

test('the custom ACP item is offered on this computer only', () => {
  assert.ok(items([], true).some((row) => row.text === 'Custom ACP'))
  assert.ok(!items([], false).some((row) => row.text === 'Custom ACP'))
})

test('the runtimes menu lists each one by the name a person gave it, else its account', () => {
  const runtime = (id: string, local: Partial<RuntimeInstance['local']>) =>
    ({
      id,
      provider: 'claude-code',
      kind: 'local',
      local: { signedIn: true, ...local },
    }) as RuntimeInstance
  const account = { accountLabel: 'Claude Code · sam@example.com' }
  const html = renderToStaticMarkup(
    createElement(RuntimesMenu, {
      agents: [
        runtime('named', { ...account, agentLabel: 'team-1' }),
        runtime('numbered', { ...account, agentLabel: 'Claude Code 2' }),
        runtime('default', {}),
      ],
      computer: 'Studio',
      running: true,
      onSelect: () => {},
    }),
  )

  assert.deepEqual(
    html
      .split('</li>')
      .slice(0, -1)
      .map((row) => row.slice(row.lastIndexOf('>') + 1)),
    ['team-1', 'Claude Code · sam@example.com', 'Claude Code'],
  )
})
