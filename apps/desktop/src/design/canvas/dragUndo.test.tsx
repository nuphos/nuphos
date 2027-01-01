import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// Run with: cd apps/desktop && bun test src/design/canvas/dragUndo.test.tsx

mock.module('../../hooks/useTeamRole', () => ({ useTeamRole: () => 'EDITOR' }))

const dom = new Window()

const saves: unknown[] = []

Object.assign(dom, {
  api: {
    designsApplyOps: (_team: string, _design: string, ops: unknown) => {
      saves.push(ops)

      return new Promise(() => {})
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

const design = {
  id: 'design-1',
  teamId: 'team-1',
  name: 'Example',
  pages: [
    {
      id: 'page-1',
      name: 'Page 1',
      links: [],
      objects: [{ id: 'note-1', type: 'note', text: 'Note', x: 0, y: 0, width: 200, height: 120 }],
    },
  ],
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

async function open(initial: object = design) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () =>
    root.render(
      createElement(
        ThemeContext.Provider,
        { value: { resolved: 'light' } as never },
        createElement(DesignCanvas, { teamId: 'team-1', initial: initial as never }),
      ),
    ),
  )

  const node = () => container.querySelector<HTMLElement>('.react-flow__node')!
  const press = (label: string) =>
    act(async () =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
    )
  const close = async () => {
    await act(async () => root.unmount())
    container.remove()
  }

  return { node, press, close }
}

test('a drag can be undone and redone', async () => {
  const { node, press, close } = await open()
  const mouse = (target: EventTarget, type: string, x: number, y: number) =>
    act(async () => {
      target.dispatchEvent(
        new dom.MouseEvent(type, {
          bubbles: true,
          clientX: x,
          clientY: y,
          view: dom,
        }) as never,
      )
    })
  const start = node().style.transform

  await mouse(node(), 'mousedown', 10, 10)
  await mouse(window, 'mousemove', 60, 40)
  await mouse(window, 'mousemove', 110, 70)
  await mouse(window, 'mouseup', 110, 70)
  const moved = node().style.transform

  assert.notEqual(moved, start, 'the drag moved the note')
  await press('Undo')
  assert.equal(node().style.transform, start, 'undo')
  await press('Redo')
  assert.equal(node().style.transform, moved, 'redo')

  await close()
})

test('an arrow-key move is saved and can be undone', async () => {
  const { node, press, close } = await open()
  const key = (name: string) =>
    act(async () => {
      node().dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: name, code: name, bubbles: true }) as never,
      )
    })
  const start = node().style.transform

  saves.length = 0
  await key('Enter') // selects the focused node
  await key('ArrowRight')
  const moved = node().style.transform

  assert.notEqual(moved, start, 'the arrow key moved the note')
  await act(() => new Promise((done) => setTimeout(done, 700)))
  assert.match(JSON.stringify(saves), /"x":[1-9]/, 'saved')
  await press('Undo')
  assert.equal(node().style.transform, start, 'undo')
  await press('Redo')
  assert.equal(node().style.transform, moved, 'redo')

  await close()
})

test('holding an arrow key is a single undo step', async () => {
  const { node, press, close } = await open()
  const fire = (target: EventTarget, type: string, init: object) =>
    act(async () => {
      const Event = type.startsWith('key') ? dom.KeyboardEvent : dom.MouseEvent

      target.dispatchEvent(new Event(type, { bubbles: true, view: dom, ...init }) as never)
    })
  const right = (repeat: boolean) =>
    fire(node(), 'keydown', { key: 'ArrowRight', code: 'ArrowRight', repeat })
  const start = node().style.transform

  await fire(node(), 'mousedown', { clientX: 10, clientY: 10 })
  await fire(window, 'mousemove', { clientX: 60, clientY: 40 })
  await fire(window, 'mousemove', { clientX: 110, clientY: 70 })
  await fire(window, 'mouseup', { clientX: 110, clientY: 70 })
  const dragged = node().style.transform

  assert.notEqual(dragged, start, 'the drag moved the note')

  await fire(node(), 'keydown', { key: 'Enter', code: 'Enter' })
  await right(false)
  for (let i = 0; i < 5; i++) await right(true)
  assert.notEqual(node().style.transform, dragged, 'the held key moved the note')
  await press('Undo')
  assert.equal(node().style.transform, dragged, 'undo the hold')
  await press('Undo')
  assert.equal(node().style.transform, start, 'undo the drag')

  await close()
})

test('a drop keeps what a teammate moved during the drag', async () => {
  const note = { type: 'note', text: 'Note', width: 200, height: 120 }
  const section = { id: 'section-1', type: 'section', name: 'Group', x: 0, y: 0 }
  const inside = { ...note, id: 'inside', x: 20, y: 20 }
  const outside = { ...note, id: 'outside', x: 600, y: 0 }
  const shared = (objects: object[], updatedAt: string) => ({
    ...design,
    pages: [{ id: 'page-1', name: 'Page 1', links: [], objects }],
    updatedAt,
  })
  const frame = { ...section, width: 400, height: 300 }
  let arrive = () => {}

  Object.assign(Reflect.get(dom, 'api') as object, {
    designsStamp: () => Promise.resolve({ updatedAt: 'later' }),
    designsGet: () =>
      new Promise((done) => {
        arrive = () => done(shared([frame, inside, { ...outside, x: 900 }], 'later'))
      }),
  })
  const { close } = await open(shared([frame, inside, outside], design.updatedAt))
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!
  const mouse = (target: EventTarget, type: string, x: number, y: number) =>
    act(async () => {
      target.dispatchEvent(
        new dom.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, view: dom }) as never,
      )
    })
  const start = at('inside').style.transform

  // Let a poll go out, so its answer can land in the middle of the drag.
  await act(() => new Promise((done) => setTimeout(done, 2100)))
  saves.length = 0
  await mouse(at('section-1'), 'mousedown', 10, 10)
  await mouse(window, 'mousemove', 60, 40)
  await mouse(window, 'mousemove', 110, 70)
  // Outside act, which never settles around an update that lands mid-drag here.
  arrive()
  await new Promise((done) => setTimeout(done, 100))
  await mouse(window, 'mouseup', 110, 70)

  assert.equal(at('outside').style.transform, 'translate(900px,0px)', 'their move stays')
  assert.notEqual(at('inside').style.transform, start, 'the section carried its note')
  await act(() => new Promise((done) => setTimeout(done, 700)))
  assert.match(JSON.stringify(saves), /"inside"/, 'the carried note is saved')
  assert.doesNotMatch(JSON.stringify(saves), /"outside"/, 'their note is not written back')

  await close()
}, 15_000)

test('arrow keys move a section together with its contents', async () => {
  const note = { type: 'note', text: 'Note', width: 200, height: 120 }
  const { close, press } = await open({
    ...design,
    pages: [
      {
        id: 'page-1',
        name: 'Page 1',
        links: [],
        objects: [
          { id: 'section-1', type: 'section', title: 'Group', x: 0, y: 0, width: 400, height: 300 },
          { ...note, id: 'inside', x: 20, y: 20 },
          // Just outside: the section covers it partway through the hold.
          { ...note, id: 'near', x: 210, y: 160 },
        ],
      },
    ],
  })
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!
  const places = () => ['section-1', 'inside', 'near'].map((id) => at(id).style.transform)
  const key = (name: string, repeat = false) =>
    act(async () => {
      at('section-1').dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: name, code: name, repeat, bubbles: true }) as never,
      )
    })
  const start = places()

  await key('Enter')
  await key('ArrowRight')
  for (let i = 0; i < 4; i++) await key('ArrowRight', true)

  assert.deepEqual(places(), [
    'translate(25px,0px)',
    'translate(45px,20px)',
    'translate(210px,160px)',
  ])
  await press('Undo')
  assert.deepEqual(places(), start, 'one undo puts both back')

  await close()
})

test('a held arrow key follows a change of section', async () => {
  const section = { type: 'section', title: 'Group', y: 0, width: 400, height: 300 }
  const note = { type: 'note', text: 'Note', y: 20, width: 200, height: 120 }
  const { close, press } = await open({
    ...design,
    pages: [
      {
        id: 'page-1',
        name: 'Page 1',
        links: [],
        objects: [
          { ...section, id: 'first', x: 0 },
          { ...note, id: 'in-first', x: 20 },
          { ...section, id: 'second', x: 600 },
          { ...note, id: 'in-second', x: 620 },
        ],
      },
    ],
  })
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!
  const places = () =>
    ['first', 'in-first', 'second', 'in-second'].map((id) => at(id).style.transform)
  const key = (id: string, name: string, repeat = false) =>
    act(async () => {
      at(id).dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: name, code: name, repeat, bubbles: true }) as never,
      )
    })
  const start = places()

  await key('first', 'Enter')
  await key('first', 'ArrowRight')
  await key('second', 'Enter') // stands in for a click, which also changes the selection
  await key('second', 'ArrowRight', true)

  assert.deepEqual(places(), [
    'translate(5px,0px)',
    'translate(25px,20px)',
    'translate(605px,0px)',
    'translate(625px,20px)',
  ])
  await press('Undo')
  assert.deepEqual(places(), start, 'one undo puts everything back')

  await close()
})

test('dragging an unselected section carries a selected object inside it', async () => {
  const { close } = await open({
    ...design,
    pages: [
      {
        id: 'page-1',
        name: 'Page 1',
        links: [],
        objects: [
          { id: 'section-1', type: 'section', title: 'Group', x: 0, y: 0, width: 400, height: 300 },
          { id: 'inside', type: 'note', text: 'Note', x: 20, y: 20, width: 200, height: 120 },
        ],
      },
    ],
  })
  const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!
  const mouse = (target: EventTarget, type: string, x: number, y: number) =>
    act(async () => {
      target.dispatchEvent(
        new dom.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, view: dom }) as never,
      )
    })

  await act(async () => {
    at('inside').dispatchEvent(
      new dom.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }) as never,
    )
  })
  assert.match(at('inside').className, /\bselected\b/, 'the note is selected')

  await mouse(at('section-1'), 'mousedown', 10, 10)
  await mouse(window, 'mousemove', 60, 40)
  await mouse(window, 'mousemove', 110, 70)
  await mouse(window, 'mouseup', 110, 70)

  const xy = (id: string) =>
    at(id)
      .style.transform.match(/-?[\d.]+/g)!
      .map(Number)
  const [dx, dy] = xy('section-1')

  assert.ok(dx || dy, 'the section moved')
  assert.deepEqual(xy('inside'), [20 + dx!, 20 + dy!], 'the note moved with it')

  await close()
})

for (const grabbed of ['first', 'loose'])
  test(`dragging ${grabbed} carries the contents of every selected section`, async () => {
    const section = { type: 'section', title: 'Group', y: 0, width: 400, height: 300 }
    const note = { type: 'note', text: 'Note', y: 20, width: 200, height: 120 }
    const { close } = await open({
      ...design,
      pages: [
        {
          id: 'page-1',
          name: 'Page 1',
          links: [],
          objects: [
            { ...section, id: 'first', x: 0 },
            { ...note, id: 'in-first', x: 20 },
            { ...section, id: 'second', x: 600 },
            { ...note, id: 'in-second', x: 620 },
            { ...note, id: 'loose', x: 1200 },
          ],
        },
      ],
    })
    const at = (id: string) => document.querySelector<HTMLElement>(`[data-id="${id}"]`)!
    const xy = (id: string) =>
      at(id)
        .style.transform.match(/-?[\d.]+/g)!
        .map(Number)
    const fire = (target: EventTarget, event: object) =>
      act(async () => {
        target.dispatchEvent(event as never)
      })
    const key = (target: EventTarget, type: string, name: string) =>
      fire(target, new dom.KeyboardEvent(type, { key: name, code: name, bubbles: true }))
    const mouse = (target: EventTarget, type: string, x: number, y: number) =>
      fire(target, new dom.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, view: dom }))

    await key(at('first'), 'keydown', 'Enter')
    await key(at('first'), 'keyup', 'Enter')
    await key(document, 'keydown', 'Meta')
    await key(at('second'), 'keydown', 'Enter')
    await key(at('second'), 'keyup', 'Enter') // releasing any key also releases Meta
    await key(document, 'keydown', 'Meta')
    await key(at('loose'), 'keydown', 'Enter')
    await key(document, 'keyup', 'Meta')
    assert.equal(document.querySelectorAll('.react-flow__node.selected').length, 3)

    await mouse(at(grabbed), 'mousedown', 10, 10)
    await mouse(window, 'mousemove', 60, 40)
    await mouse(window, 'mousemove', 110, 70)
    await mouse(window, 'mouseup', 110, 70)
    const [dx, dy] = xy('first')

    assert.ok(dx! > 0, 'the sections moved')
    assert.deepEqual(xy('second'), [600 + dx!, dy!])
    assert.deepEqual(xy('in-first'), [20 + dx!, 20 + dy!])
    assert.deepEqual(xy('in-second'), [620 + dx!, 20 + dy!], 'the other note moved too')

    await close()
  })
