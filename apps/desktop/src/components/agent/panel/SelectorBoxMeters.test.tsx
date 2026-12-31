import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createContext, createElement, useContext } from 'react'

import type { AgentDevice } from '../../../api/device-types'
import type { RuntimeInstance } from '../../../types/runtime'
import type { ReactNode } from 'react'

// #9020: a computer's row in the runtime menu shows a CPU, memory or disk meter only from the
// warning level on, and keeps it until the menu closes.

// Base UI's menu does not render in happy-dom; an open menu renders its items, a closed one none.
const Open = createContext(false)
const passthrough = ({ children }: { children?: ReactNode }) => createElement('div', null, children)

mock.module('../../ui/menu', () => ({
  Menu: ({ open, children }: { open: boolean; children?: ReactNode }) =>
    createElement(Open.Provider, { value: open }, children),
  MenuTrigger: passthrough,
  MenuContent: ({ children }: { children?: ReactNode }) =>
    useContext(Open) ? createElement('div', null, children) : null,
  MenuItem: passthrough,
  MenuSeparator: () => null,
  MenuGroup: passthrough,
  MenuGroupLabel: passthrough,
  MenuSubmenu: passthrough,
  MenuSubmenuTrigger: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-trigger': '' }, children),
}))
mock.module('../../../hooks/useThisComputer', () => ({ useThisComputer: () => null }))
mock.module('../../../hooks/useAgentUpdates', () => ({ useAgentUpdates: () => new Map() }))

// The hook keeps its last list while the menu is closed, and hands it out again on opening.
let devices: { list: { devices: AgentDevice[] } | null; error: boolean } = {
  list: null,
  error: false,
}

mock.module('../../../views/settings/useAgentDevices', () => ({ useAgentDevices: () => devices }))
mock.module('./usePickerFixes', () => ({
  usePickerFixes: () => ({
    fixes: {
      viewer: { viewerId: 'u1', isTeamAdmin: false, onThisComputer: () => false, members: null },
      run: () => null,
      busy: () => false,
      canAsk: () => false,
    },
    dialogs: null,
  }),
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

const { RuntimeSelector } = await import('./RuntimeSelector')
const { createRoot } = await import('react-dom/client')

const GB = 1024 ** 3
const STUDIO = 'Studio Mac'
const OFFICE = 'Office Mac'

const computer = (label: string, [cpu, memory, disk]: number[], metricsStatus = 'live') =>
  ({
    deviceId: label,
    label,
    metricsStatus,
    metrics: {
      sampledAt: '2026-12-01T00:00:00.000Z',
      cpuPercent: cpu,
      memory: { used: ((memory ?? 0) / 100) * 32 * GB, total: 32 * GB },
      disk: { used: ((disk ?? 0) / 100) * 500 * GB, total: 500 * GB },
    },
  }) as unknown as AgentDevice

const runtimeOn = (label: string) =>
  ({
    id: `claude-${label}`,
    provider: 'claude-code',
    label: 'Claude Code',
    status: 'active',
    local: { deviceId: label, deviceLabel: label, online: true },
  }) as unknown as RuntimeInstance

/** The runtime selector, closed, with no device list yet. */
async function selector() {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)
  let open = false
  let on = [STUDIO]
  const render = () =>
    act(async () =>
      root.render(
        createElement(RuntimeSelector, {
          teamId: 't1',
          menuOpen: open,
          value: null,
          options: on.map(runtimeOn),
          onSelect: () => null,
        }),
      ),
    )
  const row = (label: string) =>
    [...host.querySelectorAll('[data-trigger]')].find((one) => one.textContent?.includes(label))

  devices = { list: null, error: false }
  await render()

  return {
    host,
    setOpen: (next: boolean) => {
      open = next

      return render()
    },
    /** The next device list, as the 5 s poll brings it. */
    list: (...next: AgentDevice[]) => {
      devices = { list: { devices: next }, error: false }
      if (next.length > 0) on = next.map((device) => device.label)

      return render()
    },
    fail: () => {
      devices = { ...devices, error: true }

      return render()
    },
    meters: (label = STUDIO) => {
      const found = row(label)

      assert.ok(found, `${label} is not in the menu`)

      return [...found.querySelectorAll('[role="meter"]')].map((meter) => meter.textContent)
    },
    /** The pointer comes onto the list of computers, or leaves it. */
    pointer: (over: boolean) =>
      act(async () => {
        const event = new dom.MouseEvent(over ? 'pointerover' : 'pointerout', { bubbles: true })

        row(on[0] ?? STUDIO)?.dispatchEvent(event as unknown as Event)
      }),
    done: () => act(async () => root.unmount()),
  }
}

/** What one reading shows in a menu just opened. */
async function firstLook(reading: number[], status?: string) {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, reading, status))
  const seen = menu.meters()

  await menu.done()

  return seen
}

test('a computer below the warning level shows no meter, and keeps its capacity line', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [20, 45, 79]))
  assert.deepEqual(menu.meters(), [])
  assert.ok(menu.host.textContent?.includes('Memory 14.4 / 32 GB · Disk 395 / 500 GB'))
  await menu.done()
})

test('only the meters at the warning level show, in the usual order', async () => {
  assert.deepEqual(await firstLook([20, 80, 40]), ['MEM80%'])
  assert.deepEqual(await firstLook([96, 45, 88]), ['CPU96%', 'DISK88%'])
  assert.deepEqual(await firstLook([100, 95, 80]), ['CPU100%', 'MEM95%', 'DISK80%'])
})

test('an almost full disk still says so on its meter', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [20, 45, 93]))
  assert.deepEqual(menu.meters(), ['DISK93%'])
  assert.equal(
    menu.host.querySelector('[role="meter"]')?.getAttribute('title'),
    'Studio Mac’s disk is almost full (93%).',
  )
  await menu.done()
})

test('no live reading shows no meter', async () => {
  assert.deepEqual(await firstLook([96, 96, 96], 'stale'), [])
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [96, 45, 40]))
  assert.deepEqual(menu.meters(), ['CPU96%'])
  await menu.fail()
  assert.deepEqual(menu.meters(), [])
  await menu.done()
})

test('a meter that showed stays while the menu is open, and is gone from the next one', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]))
  assert.deepEqual(menu.meters(), ['CPU85%'])
  await menu.list(computer(STUDIO, [70, 45, 40]))
  assert.deepEqual(menu.meters(), ['CPU70%'])
  await menu.list(computer(STUDIO, [70, 90, 40]))
  assert.deepEqual(menu.meters(), ['CPU70%', 'MEM90%'])
  await menu.list(computer(STUDIO, [70, 60, 40]))
  assert.deepEqual(menu.meters(), ['CPU70%', 'MEM60%'])
  await menu.setOpen(false)
  await menu.setOpen(true)
  assert.deepEqual(menu.meters(), [])
  await menu.done()
})

test('a high reading left from the last menu is not kept once a lower one arrives', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]))
  await menu.setOpen(false)
  // Opening again shows the old list first, as every other part of the menu does.
  await menu.setOpen(true)
  assert.deepEqual(menu.meters(), ['CPU85%'])
  await menu.list(computer(STUDIO, [70, 45, 40]))
  assert.deepEqual(menu.meters(), [])
  // From the first new list on, a high reading is kept again.
  await menu.list(computer(STUDIO, [82, 45, 40]))
  await menu.list(computer(STUDIO, [70, 45, 40]))
  assert.deepEqual(menu.meters(), ['CPU70%'])
  await menu.done()
})

test('each computer keeps its own meters when the list of computers changes', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]), computer(OFFICE, [20, 45, 93]))
  assert.deepEqual([menu.meters(STUDIO), menu.meters(OFFICE)], [['CPU85%'], ['DISK93%']])
  // They trade places and cool down: neither takes the other's.
  await menu.list(computer(OFFICE, [20, 45, 60]), computer(STUDIO, [70, 45, 40]))
  assert.deepEqual([menu.meters(STUDIO), menu.meters(OFFICE)], [['CPU70%'], ['DISK60%']])
  // One leaves the list, and another takes its place.
  await menu.list(computer('Render Mac', [70, 45, 60]), computer(STUDIO, [70, 45, 40]))
  assert.deepEqual([menu.meters('Render Mac'), menu.meters(STUDIO)], [[], ['CPU70%']])
  await menu.done()
})

test('no meter comes or goes while the pointer is on the menu, so no row moves under it', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]), computer(OFFICE, [20, 45, 40]))
  await menu.setOpen(false)
  await menu.setOpen(true)
  await menu.pointer(true)
  // The list left from the last menu is replaced, and another reading crosses the line.
  await menu.list(computer(STUDIO, [70, 45, 40]), computer(OFFICE, [20, 90, 40]))
  assert.deepEqual([menu.meters(STUDIO), menu.meters(OFFICE)], [['CPU70%'], []])
  await menu.pointer(false)
  assert.deepEqual([menu.meters(STUDIO), menu.meters(OFFICE)], [[], ['MEM90%']])
  // Closing with the pointer still on it does not hold the next menu.
  await menu.pointer(true)
  await menu.setOpen(false)
  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [96, 45, 40]), computer(OFFICE, [20, 45, 40]))
  assert.deepEqual([menu.meters(STUDIO), menu.meters(OFFICE)], [['CPU96%'], []])
  await menu.done()
})

test('a first device list that arrives under the pointer adds no meter', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.pointer(true)
  await menu.list(computer(STUDIO, [85, 45, 40]))
  assert.deepEqual(menu.meters(), [])
  await menu.pointer(false)
  assert.deepEqual(menu.meters(), ['CPU85%'])
  await menu.done()
})

test('a poll that fails under the pointer takes no meter away', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]))
  await menu.pointer(true)
  await menu.list(computer(STUDIO, [88, 45, 40]))
  await menu.fail()
  assert.deepEqual(menu.meters(), ['CPU88%'])
  await menu.pointer(false)
  assert.deepEqual(menu.meters(), [])
  await menu.done()
})

test('a reading that turns stale under the pointer takes no meter away', async () => {
  const menu = await selector()

  await menu.setOpen(true)
  await menu.list(computer(STUDIO, [85, 45, 40]))
  await menu.pointer(true)
  await menu.list(computer(STUDIO, [85, 45, 40], 'stale'))
  assert.deepEqual(menu.meters(), ['CPU85%'])
  await menu.pointer(false)
  assert.deepEqual(menu.meters(), [])
  await menu.done()
})
