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
// The next save is applied, but its reply never arrives.
let loseReply = false

// What the server does with ops, whether they are this canvas's or a teammate's.
function write(ops: DesignOp[]) {
  stored = { ...applyDesignOps(stored, ops), updatedAt: `v${String(++version)}` }
}

// Replies a test can keep on their way: each is read when asked and delivered on release.
const held: Partial<Record<'stamp' | 'get' | 'save', Promise<void>>> = {}

function hold(reply: keyof typeof held) {
  let release = () => {}

  held[reply] = new Promise<void>((done) => {
    release = done
  })

  return async () => {
    delete held[reply]
    release()
    await wait(100)
  }
}

Object.assign(dom, {
  api: {
    designsStamp: async () => {
      await held.stamp

      return { updatedAt: stored.updatedAt }
    },
    designsGet: async () => {
      const read = structuredClone(stored)

      await held.get

      return read
    },
    designsApplyOps: async (_team: string, _design: string, ops: DesignOp[]) => {
      write(ops)
      if (loseReply) {
        loseReply = false
        throw new Error('timed out')
      }
      const saved = structuredClone(stored)

      await held.save

      return saved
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

test('undo keeps what a teammate changed on the object moved here', async () => {
  const { move, press, close } = await open()

  await move()
  await afterSave()
  const mine = stored.pages[0]!.objects[0]!

  write([
    {
      op: 'upsertObjects',
      pageId: 'page-1',
      objects: [{ ...mine, text: 'theirs', width: 320 } as DesignObject],
    },
  ])
  await afterPoll()

  await press('Undo')
  assert.deepEqual(stored.pages[0]!.objects, [{ ...mine, x: 0, text: 'theirs', width: 320 }])
  await close()
}, 15_000)

test('a poll that reads this save before its reply does not take the move for theirs', async () => {
  const { move, press, close } = await open()
  const answerPoll = hold('stamp')

  await afterPoll()
  const answerSave = hold('save')

  await move()
  await afterSave()
  await answerPoll()
  await answerSave()

  await press('Undo')
  assert.deepEqual(onServer(), ['mine@0'])
  await close()
}, 15_000)

test('a poll answered with the document from before a save is dropped', async () => {
  const { move, press, close } = await open()
  const answerPoll = hold('get')

  theyAdd()
  await afterPoll()
  await move()
  await afterSave()
  await answerPoll()

  await press('Undo')
  assert.deepEqual(onServer(), ['mine@0', 'theirs@600'])
  await close()
}, 15_000)

test('undo takes back a move whose save reply was lost', async () => {
  const { move, press, close } = await open()

  loseReply = true
  await move()
  await afterSave()
  await afterPoll()

  await press('Undo')
  assert.deepEqual(onServer(), ['mine@0'])
  await close()
}, 15_000)

test('a move sent before their edit was polled keeps both', async () => {
  const { move, press, close } = await open()
  const mine = stored.pages[0]!.objects[0]!

  await move()
  write([
    {
      op: 'upsertObjects',
      pageId: 'page-1',
      objects: [{ ...mine, text: 'theirs' } as DesignObject],
    },
  ])
  await afterSave()
  const [saved] = stored.pages[0]!.objects

  assert.notEqual(saved!.x, 0, 'the move is saved')
  assert.equal(saved!.type === 'note' && saved.text, 'theirs', 'their text survives')
  await press('Undo')
  assert.deepEqual(stored.pages[0]!.objects, [{ ...mine, text: 'theirs' }])
  await close()
}, 15_000)
