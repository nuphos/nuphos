import assert from 'node:assert/strict'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { TeamComputer } from '../../api/device-types'

const dialog: { title?: string; onConfirm?: () => Promise<void> } = {}

mock.module('../../components/ConfirmDialog', () => ({
  ConfirmDialog: (props: typeof dialog) => {
    Object.assign(dialog, props)

    return null
  },
}))

const dom = new Window()
const calls: unknown[][] = []
let computers: TeamComputer[] = []
let roster: () => unknown
const people = [
  { id: 'u1', email: 'mei@example.com' },
  { id: 'left', email: 'kai@example.com' },
]
const answers: Record<string, (...args: unknown[]) => unknown> = {
  teamComputers: () => computers,
  atlasListTeamMembers: () => roster(),
  teamComputerRemove: (...args) => calls.push(['remove', ...args]),
  deviceRemove: (...args) => {
    calls.push(['delete', ...args])

    return { ok: true }
  },
}

Object.assign(dom, {
  api: new Proxy(
    {},
    {
      get:
        (_, name: string) =>
        async (...args: unknown[]) =>
          answers[name] ? answers[name](...args) : new Promise(() => {}),
    },
  ),
})
for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  location: dom.location,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  Element: dom.Element,
  Node: dom.Node,
  Event: dom.Event,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { createRoot } = await import('react-dom/client')
const { queryKeys } = await import('../../lib/query/keys')
const { TeamComputers } = await import('./TeamComputers')

const computer = (fields: Partial<TeamComputer>): TeamComputer => ({
  deviceId: 'd1',
  ownerUserId: 'u1',
  ownerIsMember: true,
  label: 'Studio Mac',
  platform: 'darwin',
  createdAt: '2026-11-16T00:00:00Z',
  ...fields,
})

async function mount(
  list: TeamComputer[],
  readRoster: () => unknown = () => people,
  cachedRoster?: unknown,
) {
  computers = list
  roster = readRoster
  calls.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })

  if (cachedRoster) queries.setQueryData(queryKeys.teamMembersWithRemoved('team'), cachedRoster)
  let changed = 0

  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(TeamComputers, { teamId: 'team', onChanged: () => changed++ }),
      ),
    ),
  )
  const settle = async (ready: () => boolean) => {
    for (let tries = 0; tries < 200 && !ready(); tries++)
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
  }

  await settle(
    () =>
      queries.getQueryData(queryKeys.teamComputers('team')) !== undefined &&
      (list.length === 0 || container.textContent !== ''),
  )

  return {
    container,
    settle,
    changed: () => changed,
    removeRow: async (row: number) => {
      const button = [...container.querySelectorAll('li button')][row] as unknown as HTMLElement

      await act(() => button.click())
      await act(() => dialog.onConfirm!())
    },
    unmount: () => act(() => root.unmount()),
  }
}

test('an administrator deletes a Box and takes a former member’s computer out of the team', async () => {
  const page = await mount([
    computer({ deviceId: 'box', label: 'Build Box', platform: 'linux', box: true }),
    computer({ deviceId: 'mac', ownerUserId: 'left', ownerIsMember: false }),
  ])

  try {
    const rows = [...page.container.querySelectorAll('li')].map((row) => row.textContent)

    assert.match(rows[0]!, /Build Box.*Delete$/)
    assert.doesNotMatch(rows[0]!, /Former member/)
    assert.match(rows[1]!, /Studio Mac.*Former member.*Remove$/)

    await page.removeRow(0)
    assert.equal(dialog.title, 'Delete Build Box (mei@example.com)?')
    await page.removeRow(1)
    assert.equal(dialog.title, 'Remove Studio Mac (kai@example.com)?')
    assert.deepEqual(calls, [
      ['delete', 'box', 'team'],
      ['remove', 'team', 'left', 'mac'],
    ])
    assert.equal(page.changed(), 2)
  } finally {
    await page.unmount()
  }
})

test('two Boxes with one label are told apart by their owners', async () => {
  const page = await mount([
    computer({ deviceId: 'a', label: 'Computer 1', box: true }),
    computer({ deviceId: 'b', label: 'Computer 1', box: true, ownerUserId: 'left' }),
    // Not in the roster, e.g. an account that is gone.
    computer({ deviceId: 'c', label: 'Computer 1', box: true, ownerUserId: 'gone' }),
  ])

  try {
    const names = [...page.container.querySelectorAll('li button')].map((button) =>
      button.getAttribute('aria-label'),
    )

    assert.deepEqual(names, [
      'Delete Computer 1 (mei@example.com)?',
      'Delete Computer 1 (kai@example.com)?',
      'Delete Computer 1 (gone)?',
    ])
    await page.removeRow(1)
    assert.equal(dialog.title, names[1])
    assert.deepEqual(calls, [['delete', 'b', 'team']])
  } finally {
    await page.unmount()
  }
})

test('someone who joined after the roster was cached is named', async () => {
  const page = await mount([computer({ ownerUserId: 'left' })], () => people, [people[0]])
  const name = () => page.container.querySelector('li button')?.getAttribute('aria-label')

  try {
    await page.settle(() => name() === 'Remove Studio Mac (kai@example.com)?')
    assert.equal(name(), 'Remove Studio Mac (kai@example.com)?')
  } finally {
    await page.unmount()
  }
})

test('no computer can be removed while its owner is unknown', async () => {
  let fails = true
  const page = await mount([computer({})], () => {
    if (fails) throw new Error('offline')

    return people
  })
  const buttons = () =>
    [...page.container.querySelectorAll('button')].map((button) => button.textContent)

  try {
    assert.deepEqual(buttons(), ['Retry'])
    fails = false
    await act(() => (page.container.querySelector('button') as unknown as HTMLElement).click())
    await page.settle(() => buttons()[0] === 'Remove')
    assert.deepEqual(buttons(), ['Remove'])
  } finally {
    await page.unmount()
  }
})

test('a team without computers shows no section', async () => {
  const page = await mount([])

  try {
    assert.equal(page.container.textContent, '')
  } finally {
    await page.unmount()
  }
})
