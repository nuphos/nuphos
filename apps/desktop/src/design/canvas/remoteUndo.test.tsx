import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import { applyDesignOps } from '../designOps'

import type { Design, DesignObject, DesignOp } from '../schema'

// Run with: cd apps/desktop && bun test src/design/canvas/remoteUndo.test.tsx

mock.module('../../hooks/useTeamRole', () => ({ useTeamRole: () => 'EDITOR' }))

const dom = new Window()

const note = (id: string, x: number): DesignObject => ({
  id,
  type: 'note',
  text: id,
  x,
  y: 0,
  width: 200,
  height: 120,
})

const initial: Design = {
  id: 'design-1',
  teamId: 'team-1',
  name: 'Example',
  pages: [{ id: 'page-1', name: 'Page 1', links: [], objects: [note('mine', 0)] }],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

let stored = initial
let version = 0

// What the server does with ops, whether they are this canvas's or a teammate's.
function write(ops: DesignOp[]) {
  stored = { ...applyDesignOps(stored, ops), updatedAt: `v${String(++version)}` }
}

Object.assign(dom, {
  api: {
    designsStamp: () => Promise.resolve({ updatedAt: stored.updatedAt }),
    designsGet: () => Promise.resolve(structuredClone(stored)),
    designsApplyOps: (_team: string, _design: string, ops: DesignOp[]) => {
      write(ops)

      return Promise.resolve(structuredClone(stored))
    },
  },
})

const browser: Record<string, unknown> = {
  window: dom,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
}

for (const key of Object.getOwnPropertyNames(dom))
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
for (const [key, value] of Object.entries(browser))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

// React reads the DOM it runs in once, on import.
const { createRoot } = await import('react-dom/client')
const { DesignCanvas } = await import('./DesignCanvas')
const { ThemeContext } = await import('../../hooks/useTheme')

const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)))
const afterSave = () => wait(900)
const afterPoll = () => wait(2300)
const onServer = () => stored.pages[0]!.objects.map((o) => `${o.id}@${String(o.x)}`)

const theyAdd = () =>
  write([{ op: 'upsertObjects', pageId: 'page-1', objects: [note('theirs', 600)] }])

async function open() {
  stored = initial
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () =>
    root.render(
      createElement(
        ThemeContext.Provider,
        { value: { resolved: 'light' } as never },
        createElement(DesignCanvas, { teamId: 'team-1', initial }),
      ),
    ),
  )

  const node = () => container.querySelector<HTMLElement>('[data-id="mine"]')!
  const key = (name: string) =>
    act(async () => {
      node().dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: name, code: name, bubbles: true }) as never,
      )
    })
  const move = async () => {
    await key('Enter') // selects the focused node
    await key('ArrowRight')
  }
  const press = async (label: string) => {
    await act(async () =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    )
    await afterSave()
  }
  const close = async () => {
    await act(async () => root.unmount())
    container.remove()
  }

  return { move, press, close }
}

test('undo and redo keep what a teammate added since', async () => {
  const { move, press, close } = await open()

  await move()
  await afterSave()
  const moved = onServer()

  assert.notDeepEqual(moved, ['mine@0'], 'the move is saved')
  theyAdd()
  await afterPoll()

  await press('Undo')
  assert.deepEqual(onServer(), ['mine@0', 'theirs@600'], 'undo')
  await press('Redo')
  assert.deepEqual(onServer(), [...moved, 'theirs@600'], 'redo')
  await close()
}, 15_000)

test('undo keeps what came back with a save', async () => {
  const { move, press, close } = await open()

  await move()
  theyAdd()
  await afterSave()

  await press('Undo')
  assert.deepEqual(onServer(), ['mine@0', 'theirs@600'])
  await close()
}, 15_000)

test('undoing a move does not bring back an object a teammate deleted', async () => {
  const { move, press, close } = await open()

  await move()
  await afterSave()
  write([{ op: 'deleteObjects', pageId: 'page-1', objectIds: ['mine'] }])
  await afterPoll()

  await press('Undo')
  assert.deepEqual(onServer(), [], 'undo')
  await press('Redo')
  assert.deepEqual(onServer(), [], 'redo')
  await close()
}, 15_000)
