import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { AgentUpdate } from '../../../hooks/useAgentUpdates'
import type { RuntimeInstance, RuntimeQuota } from '../../../types/runtime'
import type { ReactNode } from 'react'

// #7289: a computer's runtimes, one line each with their tightest window, run by what is left
// there; the used-up ones end the list in their own group. The check alone says which is selected.

// Base UI's menu does not render in happy-dom; an open menu renders its items, and a submenu
// renders its trigger and content inside one element.
const passthrough = ({ children }: { children?: ReactNode }) => createElement('div', null, children)

mock.module('../../ui/menu', () => ({
  MenuContent: passthrough,
  MenuGroup: ({ children }: { children?: ReactNode }) =>
    createElement('div', { role: 'group' }, children),
  MenuGroupLabel: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-group-label': '' }, children),
  MenuItem: ({ children, selected }: { children?: ReactNode; selected?: boolean }) =>
    createElement('div', { role: 'menuitem', 'data-end-check': selected || undefined }, children),
  MenuSubmenu: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-submenu': '' }, children),
  MenuSubmenuTrigger: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-trigger': '' }, children),
}))
mock.module('../../ui/tooltip', () => ({
  Tooltip: ({ children, content }: { children?: ReactNode; content?: ReactNode }) =>
    createElement(
      'span',
      { 'data-tooltip': '' },
      children,
      createElement('span', { 'data-tooltip-content': '' }, content),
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
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { SelectorBoxMenu } = await import('./SelectorBoxMenu')
const { createRoot } = await import('react-dom/client')

const noop = () => null
const runtime = (id: string) =>
  ({
    id,
    provider: 'claude-code',
    label: id,
    status: 'active',
    kind: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    local: {
      ownerUserId: 'u1',
      deviceId: 'mac',
      deviceLabel: 'Test Mac',
      agentLabel: id,
      signedIn: true,
    },
  }) as unknown as RuntimeInstance

const usage = (id: string, session: number, week: number): [string, RuntimeQuota] => [
  id,
  {
    runtimeId: id,
    provider: 'claude-code',
    fetchedAt: '2026-12-01T00:00:00.000Z',
    available: true,
    windows: [
      { id: 'five_hour', label: '5-hour', hours: 5, usedPercent: session, resetsAt: null },
      { id: 'seven_day', label: 'Weekly', hours: 168, usedPercent: week, resetsAt: null },
    ],
  },
]

// Left in the tightest window: Ash 18%, Birch 0%, Cedar 75%, Dune 55%, Elm 0%.
const agents = ['Ash', 'Birch', 'Cedar', 'Dune', 'Elm'].map(runtime)
const quotas = new Map([
  usage('Ash', 0, 82),
  usage('Birch', 38, 100),
  usage('Cedar', 10, 25),
  usage('Dune', 45, 20),
  usage('Elm', 100, 15),
])
const fixes = {
  viewer: { viewerId: 'u1', isTeamAdmin: false, onThisComputer: () => false, members: null },
  run: () => null,
  busy: () => false,
  canAsk: () => false,
}

const rows = (within: Element) =>
  [...within.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent ?? '')

async function render(
  selectedId?: string,
  updates: ReadonlyMap<string, AgentUpdate> = new Map(),
  listedAgents = agents,
  listedQuotas = quotas,
) {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)

  await act(async () =>
    root.render(
      createElement(SelectorBoxMenu, {
        group: { id: 'mac', label: 'Test Mac', agents: listedAgents, unavailable: null },
        selectedId,
        metricsUnavailable: true,
        quotas: listedQuotas,
        updates,
        fixes: fixes as never,
        onSelect: () => null,
      }),
    ),
  )
  // The used-up group sits in the computer's own submenu, never one level further.
  const usedUp = [...host.querySelectorAll('[data-submenu] [role="group"]')].find((el) =>
    el.querySelector('[data-group-label]')?.textContent?.includes('ut of quota'),
  )
  const listed = rows(host).filter((row) => !usedUp || !rows(usedUp).includes(row))

  return { host, root, usedUp, listed, grouped: usedUp ? rows(usedUp) : [] }
}

const named = (texts: string[]) => texts.map((row) => /^[A-Z][a-z]+/u.exec(row)?.[0])
const checkedRows = (within: Element) =>
  named(
    [...within.querySelectorAll('[role="menuitem"]')]
      .filter((row) => row.querySelector('[aria-label="Selected"]'))
      .map((row) => row.textContent ?? ''),
  )

test('runtimes run by what is left in their tightest window, one window each', async () => {
  const { host, root, usedUp, listed, grouped } = await render()

  assert.deepEqual(named(listed), ['Cedar', 'Dune', 'Ash'])
  assert.deepEqual(
    listed.map((row) => /\d{1,3}%/u.exec(row)?.[0]),
    ['75%', '55%', '18%'],
  )
  // Ash's 5-hour window has all of it left; the line shows its week only.
  assert.ok(!listed[2]?.includes('100%'), listed[2])
  assert.equal(usedUp?.querySelector('[data-group-label]')?.textContent, 'Out of quota')
  assert.equal(host.querySelectorAll('[data-submenu] [data-submenu]').length, 0)
  // The group ends the list: its rows follow every listed one.
  assert.deepEqual(named(rows(host)), ['Cedar', 'Dune', 'Ash', 'Birch', 'Elm'])
  assert.deepEqual(named(grouped), ['Birch', 'Elm'])
  await act(async () => root.unmount())
})

test('picking a runtime moves its check and no row: most left, less left, used up or no usage', async () => {
  // Fir reports no usage.
  const all = [...agents, runtime('Fir')]
  const order = { listed: ['Cedar', 'Dune', 'Ash', 'Fir'], grouped: ['Birch', 'Elm'] }

  for (const selected of [undefined, 'Cedar', 'Dune', 'Birch', 'Fir']) {
    const { host, root, listed, grouped } = await render(selected, undefined, all)

    assert.deepEqual(
      { listed: named(listed), grouped: named(grouped) },
      order,
      `with ${selected ?? 'nothing'} selected`,
    )
    assert.deepEqual(checkedRows(host), selected ? [selected] : [])
    await act(async () => root.unmount())
  }
})

test('with every runtime used up, the group holds them all, the selected one checked in it', async () => {
  const spent = new Map(agents.map(({ id }) => usage(id, 20, 100)))
  const { root, usedUp, listed, grouped } = await render('Cedar', undefined, undefined, spent)

  assert.deepEqual(listed, [])
  assert.deepEqual(named(grouped), ['Ash', 'Birch', 'Cedar', 'Dune', 'Elm'])
  assert.deepEqual(usedUp && checkedRows(usedUp), ['Cedar'])
  await act(async () => root.unmount())
})

test("the selected runtime's check sits beside its name, so every share ends its row", async () => {
  const { host, root } = await render('Dune')
  const checks = [...host.querySelectorAll('[role="menuitem"] [aria-label="Selected"]')]

  assert.equal(checks.length, 1)
  assert.equal(checks[0]?.previousElementSibling?.textContent, 'Dune')
  assert.equal(host.querySelectorAll('[data-end-check]').length, 0)
  await act(async () => root.unmount())
})

test("the whole row opens its usage: the row takes the keyboard's focus, not the figures", async () => {
  const { host, root } = await render()
  const row = [...host.querySelectorAll('[role="menuitem"]')].find((el) =>
    el.textContent?.startsWith('Ash'),
  )
  const tooltip = row?.parentElement

  assert.ok(tooltip?.hasAttribute('data-tooltip'), 'the tooltip wraps the row')
  assert.equal(
    tooltip.querySelector(':scope > [data-tooltip-content]')?.textContent,
    '5-hour: 100% leftWeekly: 18% left',
  )
  await act(async () => root.unmount())
})

test("a runtime's name always carries its full text, with the provider when it differs", async () => {
  const { host, root } = await render(undefined, undefined, [
    runtime('Claude Code'),
    runtime('Ash'),
  ])
  // The name is a row's first truncating text.
  const titles = [...host.querySelectorAll('[role="menuitem"]')].flatMap((row) => {
    const name = row.querySelector('.truncate')

    return name ? [[name.textContent, name.getAttribute('title')]] : []
  })

  assert.deepEqual(titles.toSorted(), [
    ['Ash', 'Ash · Claude Code'],
    ['Claude Code', 'Claude Code'],
  ])
  await act(async () => root.unmount())
})

test('an update badge gives way to the name: it can shrink and its label truncates', async () => {
  const { host, root } = await render(
    undefined,
    new Map([['Ash', { state: 'available', version: '2.0.0', start: noop }]]),
  )
  const badge = [...host.querySelectorAll('button')].find((el) =>
    el.textContent?.includes('Update available'),
  )

  assert.ok(badge, 'the row shows its update')
  assert.equal(badge.classList.contains('shrink-0'), false, badge.className)
  assert.equal(badge.querySelector('.truncate')?.textContent, 'Update available')
  await act(async () => root.unmount())
})
