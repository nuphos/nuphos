import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { StrictMode, act, createElement } from 'react'

import type { ReactElement, ReactNode } from 'react'

// Run with: cd apps/desktop && bun test src/views/viewerCanvas.test.tsx

let role = 'ADMINISTRATOR'
let addToDesign = false

mock.module('../hooks/useTeamRole', () => ({ useTeamRole: () => role }))
mock.module('../hooks/useWorkspaceTab', () => ({
  useWorkspaceTab: () => ({ conversationId: 'chat-1', isActive: true }),
}))
mock.module('../app/pageMeta', () => ({ PageMeta: (p: { children: ReactNode }) => p.children }))
const page = { version: 1, kind: 'html', title: 'Example', content: '<p>Example</p>' }

mock.module('../components/agent/artifacts/useSessionArtifacts', () => ({
  useArtifactLine: () => [page],
  usePickedArtifactVersion: () => null,
}))
mock.module('../components/agent/artifacts/ArtifactToolbar', () => ({
  ArtifactToolbar: (p: { onAddToDesign?: () => void }) => {
    addToDesign = Boolean(p.onAddToDesign)

    return null
  },
}))
mock.module('../components/agent/artifacts/ArtifactFrame', () => ({ ArtifactFrame: () => null }))

const dom = new Window()

Object.assign(dom, { api: {} })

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
const { DiagramCanvas } = await import('../architecture/Canvas')
const { DesignCanvas } = await import('../design/canvas/DesignCanvas')
const { ArtifactView } = await import('./ArtifactView')
const { ThemeContext } = await import('../hooks/useTheme')
const { api } = await import('../api')

/** `strict` wraps the root, as `main.tsx` does: a nested StrictMode does not rerun effects. */
async function mount(element: ReactElement, strict = false) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  const render = (child: ReactElement) => {
    const themed = createElement(
      ThemeContext.Provider,
      { value: { resolved: 'light' } as never },
      child,
    )

    return act(async () => root.render(strict ? createElement(StrictMode, null, themed) : themed))
  }

  await render(element)

  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    )
  const fire = (target: Element | null | undefined, type: string) =>
    act(async () => {
      target?.dispatchEvent(new dom.MouseEvent(type, { bubbles: true }) as never)
    })

  return {
    container,
    button,
    fire,
    render,
    text: (value: string) =>
      [...container.querySelectorAll('span, div')].find(
        (el) => el.childElementCount === 0 && el.textContent === value,
      ),
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

const ROLES = [
  ['ADMINISTRATOR', true],
  ['EDITOR', true],
  ['VIEWER', false],
] as const

const stamps = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }

const diagram = {
  id: 'diagram-1',
  teamId: 'team-1',
  name: 'Example',
  nodes: [],
  views: [{ id: 'view-1', name: 'Structure', edges: [] }],
  ...stamps,
}

let saves = 0

Object.assign(api, {
  archGetDiagram: async () => diagram,
  archSaveDiagram: async () => {
    saves += 1

    return diagram
  },
})

/** Longer than the autosave debounce. */
const afterAutosave = () => act(() => new Promise((done) => setTimeout(done, 900)))

test('an open diagram offers a Viewer no edit mode or rename', async () => {
  for (const [name, allowed] of ROLES) {
    role = name
    const view = await mount(createElement(DiagramCanvas, { teamId: 'team-1', initial: diagram }))

    await view.fire(view.button('2D'), 'click')
    assert.equal(Boolean(view.button('Edit')), allowed, name)
    assert.equal(view.container.querySelector('input')!.readOnly, !allowed, name)
    await view.unmount()
  }
})

// The dev build runs under StrictMode, which runs every effect twice on mount.
test('opening a diagram saves nothing, and renaming it still does', async () => {
  role = 'EDITOR'
  saves = 0
  const view = await mount(
    createElement(DiagramCanvas, { teamId: 'team-1', initial: diagram }),
    true,
  )

  await afterAutosave()
  assert.equal(saves, 0, 'on open')

  const input = view.container.querySelector('input')!
  const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!

  await act(async () => {
    setValue.call(input, 'Renamed')
    input.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
  })
  await afterAutosave()
  assert.equal(saves, 1, 'after a rename')
  await view.unmount()
})

test('a remote read that lands after an edit does not undo it', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const sent: string[] = []
  let reads = 0
  let answer!: (name: string) => void

  Object.assign(api, {
    archGetDiagram: () =>
      new Promise((done) => {
        reads += 1
        const updatedAt = `2026-01-02T00:00:0${String(reads)}Z`

        answer = (name) => done({ ...diagram, name, updatedAt })
      }),
    archSaveDiagram: async (_team: string, _id: string, patch: { name: string }) => {
      sent.push(patch.name)

      return { ...diagram, updatedAt: '2026-01-03T00:00:00Z' }
    },
  })
  const nextRead = () => act(() => new Promise((done) => setTimeout(done, 1600)))
  const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!

  try {
    // The read answers before the edit is sent, then after.
    for (const sentFirst of [false, true]) {
      const view = await mount(createElement(DiagramCanvas, { teamId: 'team-1', initial: diagram }))
      const input = view.container.querySelector('input')!

      sent.length = 0
      await nextRead()
      await act(async () => {
        setValue.call(input, 'Renamed')
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      })
      if (sentFirst) await afterAutosave()
      await act(async () => answer('Before the rename'))
      assert.equal(input.value, 'Renamed')
      if (!sentFirst) await afterAutosave()
      assert.deepEqual(sent, ['Renamed'])

      // Polling carries on, and a later external edit still shows.
      await nextRead()
      await act(async () => answer('Renamed elsewhere'))
      assert.equal(input.value, 'Renamed elsewhere')
      await view.unmount()
    }
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('a failed save does not stop later remote changes from showing', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const sent: string[] = []
  let remote = diagram

  Object.assign(api, {
    archGetDiagram: async () => remote,
    archSaveDiagram: async (_team: string, _id: string, patch: { name: string }) => {
      sent.push(patch.name)
      if (sent.length === 1) throw new Error('offline')

      return { ...diagram, updatedAt: '2026-01-03T00:00:00Z' }
    },
  })
  const nextRead = () => act(() => new Promise((done) => setTimeout(done, 1600)))
  const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!

  try {
    const view = await mount(createElement(DiagramCanvas, { teamId: 'team-1', initial: diagram }))
    const input = view.container.querySelector('input')!
    const rename = (name: string) =>
      act(async () => {
        setValue.call(input, name)
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      })

    await rename('Unsaved')
    await afterAutosave()
    // Nothing newer on the server yet, so the edit stays on the canvas.
    await nextRead()
    assert.equal(input.value, 'Unsaved')

    remote = { ...diagram, name: 'Renamed elsewhere', updatedAt: '2026-01-02T00:00:00Z' }
    await nextRead()
    assert.equal(input.value, 'Renamed elsewhere')

    await rename('Renamed elsewhere, then here')
    await afterAutosave()
    assert.deepEqual(sent, ['Unsaved', 'Renamed elsewhere, then here'])
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('diagram undo and redo do nothing once the role drops to Viewer', async () => {
  role = 'EDITOR'
  const save = api.archSaveDiagram
  const sent: number[] = []
  const element = () => createElement(DiagramCanvas, { teamId: 'team-1', initial: diagram })

  api.archSaveDiagram = async (_teamId, _id, body) => {
    sent.push(body.nodes!.length)

    return diagram
  }
  const view = await mount(element())
  const press = async (name: string, shiftKey = false) => {
    role = name
    await view.render(element())
    await act(async () => {
      document.body.dispatchEvent(
        new dom.KeyboardEvent('keydown', {
          key: 'z',
          metaKey: true,
          shiftKey,
          bubbles: true,
        }) as never,
      )
    })
    await afterAutosave()
  }

  await view.fire(view.button('2D'), 'click')
  await view.fire(view.button('Edit'), 'click')
  const addNode = [...view.container.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Node',
  )

  await view.fire(addNode, 'click')
  await afterAutosave()
  assert.deepEqual(sent, [1], 'added')

  await press('VIEWER')
  assert.deepEqual(sent, [1], 'Viewer undo')

  // The same keys still work for an Editor, so the history was there all along.
  await press('EDITOR')
  assert.deepEqual(sent, [1, 0], 'Editor undo')

  await press('VIEWER', true)
  assert.deepEqual(sent, [1, 0], 'Viewer redo')
  await view.unmount()
  api.archSaveDiagram = save
})

/** As the backend does: a field sent replaces the stored one, and a stale `updatedAt` is refused. */
function diagramServer(ids: string[]) {
  const node = (id: string) => ({ id, label: id, position: { x: 0, y: 0 } })
  const server = {
    stored: { ...diagram, nodes: ids.map(node) },
    saves: 0,
    held: Promise.resolve(),
    node,
    write(patch: object) {
      const updatedAt = new Date(Date.parse(server.stored.updatedAt) + 1000).toISOString()

      server.stored = { ...server.stored, ...patch, updatedAt }

      return server.stored
    },
  }

  Object.assign(api, {
    archGetDiagram: async () => server.stored,
    archSaveDiagram: async (_team: string, _id: string, body: { updatedAt?: string }) => {
      const { updatedAt, ...patch } = body

      server.saves += 1
      await server.held
      if (updatedAt && updatedAt !== server.stored.updatedAt)
        throw new Error('__ATLAS_API_ERROR__{"message":"Changed","code":"diagram_conflict"}')

      return server.write(patch)
    },
  })

  return server
}

test('a save made over someone else’s change keeps both', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer(['mine', 'other'])

  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )

    await view.fire(view.button('2D'), 'click')
    await view.fire(view.button('Edit'), 'click')
    // Someone else adds a node, and this canvas has not read it yet.
    server.write({ nodes: [...server.stored.nodes, server.node('theirs')] })
    await view.fire(
      [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Node'),
      'click',
    )
    await afterAutosave()

    const ids = server.stored.nodes.map((n) => n.id)

    assert.equal(ids.length, 4, ids.join())
    assert.ok(ids.includes('theirs'), ids.join())
    assert.ok(view.text('theirs'), 'their node shows on this canvas')

    await view.fire(view.container.querySelector('button[title="Undo"]'), 'click')
    await afterAutosave()
    assert.deepEqual(
      server.stored.nodes.map((n) => n.id),
      ['mine', 'other', 'theirs'],
      'undo takes back only this client’s node',
    )
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
})

test('undo and redo keep a node someone else added since', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer(['mine'])
  const ids = () => server.stored.nodes.map((n) => n.id)

  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )

    await view.fire(view.button('2D'), 'click')
    await view.fire(view.button('Edit'), 'click')
    await view.fire(
      [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Node'),
      'click',
    )
    await afterAutosave()
    const added = ids()[1]

    server.write({ nodes: [...server.stored.nodes, server.node('theirs')] })
    // The poll brings their node in.
    await act(() => new Promise<void>((done) => setTimeout(done, 1600)))

    await view.fire(view.container.querySelector('button[title="Undo"]'), 'click')
    await afterAutosave()
    assert.deepEqual(ids(), ['mine', 'theirs'])

    await view.fire(view.container.querySelector('button[title="Redo"]'), 'click')
    await afterAutosave()
    assert.deepEqual(ids().toSorted(), ['mine', 'theirs', added].toSorted())
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('undoing a move does not bring back a node someone else deleted', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer(['gone', 'kept'])
  const ids = () => server.stored.nodes.map((n) => n.id)

  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )

    await view.fire(view.button('2D'), 'click')
    await view.fire(view.button('Edit'), 'click')
    await drag(view.container, 'gone', () => {})
    await afterAutosave()
    assert.ok(server.stored.nodes[0]!.position.x > 0, 'the move is saved')

    server.write({ nodes: server.stored.nodes.filter((n) => n.id !== 'gone') })
    // The poll takes their delete in.
    await act(() => new Promise<void>((done) => setTimeout(done, 1600)))

    await view.fire(view.container.querySelector('button[title="Undo"]'), 'click')
    await afterAutosave()
    assert.deepEqual(ids(), ['kept'], 'undo')

    await view.fire(view.container.querySelector('button[title="Redo"]'), 'click')
    await afterAutosave()
    assert.deepEqual(ids(), ['kept'], 'redo')
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('an edit made during a save waits for it instead of racing it', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer([])
  const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!
  let release!: () => void

  server.held = new Promise((done) => {
    release = done
  })
  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )
    const input = view.container.querySelector('input')!
    const rename = (name: string) =>
      act(async () => {
        setValue.call(input, name)
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      })

    await rename('First')
    await afterAutosave()
    await rename('Second')
    await afterAutosave()
    assert.equal(server.saves, 1, 'while the first is out')

    await act(async () => release())
    await afterAutosave()
    assert.equal(server.saves, 2)
    assert.equal(server.stored.name, 'Second')
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('an edit waiting on a save is still sent when the canvas closes', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer([])
  const setValue = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!
  let release!: () => void

  server.held = new Promise((done) => {
    release = done
  })
  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )
    const input = view.container.querySelector('input')!
    const rename = (name: string) =>
      act(async () => {
        setValue.call(input, name)
        input.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      })

    await rename('First')
    await afterAutosave()
    // Someone else saves first, so what is waiting also has to be merged.
    server.write({ nodes: [server.node('theirs')] })
    await rename('Second')
    await view.unmount()
    await act(async () => release())
    await afterAutosave()

    assert.equal(server.stored.name, 'Second')
    assert.deepEqual(
      server.stored.nodes.map((n) => n.id),
      ['theirs'],
    )
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

test('a save that settles after the canvas closes does not report a rename', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer([])
  const names: string[] = []
  let release!: () => void

  server.held = new Promise((done) => {
    release = done
  })
  try {
    const view = await mount(
      createElement(DiagramCanvas, {
        teamId: 'team-1',
        initial: server.stored,
        onRename: (name: string) => names.push(name),
      }),
    )

    await view.fire(view.button('2D'), 'click')
    await view.fire(view.button('Edit'), 'click')
    server.write({ name: 'Theirs' })
    await view.fire(
      [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Node'),
      'click',
    )
    // The save goes out before the poll brings their name in.
    await act(() => new Promise<void>((done) => setTimeout(done, 750)))
    await view.unmount()
    names.length = 0
    await act(async () => release())
    await afterAutosave()

    assert.equal(server.stored.nodes.length, 1)
    assert.deepEqual(names, [])
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

/** Presses on the node, moves, runs `meanwhile`, then lets go. */
async function drag(container: Element, id: string, meanwhile: () => Promise<void> | void) {
  const mouse = (target: EventTarget, type: string, clientX: number) =>
    act(async () => {
      target.dispatchEvent(new dom.MouseEvent(type, { bubbles: true, clientX, view: dom }) as never)
    })

  // With no layout every pointer is at the pane's edge, and the auto-pan that
  // starts there never stops.
  const { requestAnimationFrame } = globalThis

  globalThis.requestAnimationFrame = () => 0
  await mouse(container.querySelector(`.react-flow__node[data-id="${id}"]`)!, 'mousedown', 0)
  // The first move only starts the drag; the second one carries the node.
  await mouse(window, 'mousemove', 40)
  await mouse(window, 'mousemove', 80)
  await meanwhile()
  await mouse(window, 'mouseup', 80)
  globalThis.requestAnimationFrame = requestAnimationFrame
}

test('a drag keeps what a save moved meanwhile, and saves an earlier arrow-key move', async () => {
  role = 'EDITOR'
  const { archGetDiagram, archSaveDiagram } = api
  const server = diagramServer(['mine', 'other', 'keyed'])
  let release!: () => void

  server.held = new Promise((done) => {
    release = done
  })
  try {
    const view = await mount(
      createElement(DiagramCanvas, { teamId: 'team-1', initial: server.stored }),
    )
    const at = (id: string) => server.stored.nodes.find((n) => n.id === id)!.position.x

    await view.fire(view.button('2D'), 'click')
    await view.fire(view.button('Edit'), 'click')
    await view.fire(
      [...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Node'),
      'click',
    )
    await afterAutosave()
    // Someone else moves a node while that save is out.
    server.write({
      nodes: server.stored.nodes.map((n) =>
        n.id === 'other' ? { ...n, position: { x: 300, y: 0 } } : n,
      ),
    })
    const keyed = view.container.querySelector('.react-flow__node[data-id="keyed"]')!

    await view.fire(keyed, 'click')
    await act(async () => {
      keyed.dispatchEvent(
        new dom.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as never,
      )
    })
    await drag(view.container, 'mine', async () => {
      await act(async () => release())
    })
    await afterAutosave()

    assert.ok(at('mine') > 0, `dragged ${at('mine')}`)
    assert.ok(at('keyed') > 0, `arrow keys ${at('keyed')}`)
    assert.equal(at('other'), 300)

    await view.fire(view.container.querySelector('button[title="Undo"]'), 'click')
    await afterAutosave()
    assert.equal(at('mine'), 0, 'undo takes the drag back')
    assert.equal(at('other'), 300, 'and leaves their move')
    await view.unmount()
  } finally {
    Object.assign(api, { archGetDiagram, archSaveDiagram })
  }
}, 20_000)

const design = {
  id: 'design-1',
  teamId: 'team-1',
  name: 'Example',
  pages: [
    {
      id: 'page-1',
      name: 'Page 1',
      links: [],
      objects: [
        { id: 'note-1', type: 'note', text: 'Note', x: 0, y: 0, width: 200, height: 120 },
        { id: 'section-1', type: 'section', title: 'Flow', x: 0, y: 200, width: 400, height: 300 },
        {
          id: 'frame-1',
          type: 'frame',
          title: 'Screen',
          x: 500,
          y: 0,
          width: 390,
          height: 640,
          html: '<p>Screen</p>',
        },
      ],
    },
  ],
  ...stamps,
} as const

const designCanvas = () =>
  createElement(DesignCanvas, { teamId: 'team-1', initial: structuredClone(design) as never })

const openDesign = () => mount(designCanvas())

test('a right-click gives a Viewer nothing to delete, resize or link', async () => {
  for (const [name, allowed] of ROLES) {
    role = name
    const view = await openDesign()
    const has = (selector: string) => Boolean(view.container.querySelector(selector))

    assert.equal(has('.react-flow__handle.connectable'), allowed, `${name} link`)
    await view.fire(view.text('Note'), 'contextmenu')
    assert.equal(has('.react-flow__resize-control'), allowed, `${name} resize`)
    for (const type of ['keydown', 'keyup'])
      await act(async () => {
        document.dispatchEvent(
          new dom.KeyboardEvent(type, { key: 'Delete', code: 'Delete', bubbles: true }) as never,
        )
        await new Promise((done) => setTimeout(done, 50))
      })
    assert.equal(Boolean(view.text('Note')), !allowed, `${name} delete`)
    await view.unmount()
  }
})

test('an open design offers a Viewer no tools, history or title editing', async () => {
  for (const [name, allowed] of ROLES) {
    role = name
    const view = await openDesign()

    for (const label of ['Select', 'Sticky note', 'Undo', 'Shape'])
      assert.equal(Boolean(view.button(label)), allowed, `${name} ${label}`)
    assert.equal(view.button('Example')!.disabled, !allowed, name)
    assert.equal(
      Boolean(view.container.querySelector('.react-flow__node.draggable')),
      allowed,
      `${name} drag`,
    )

    await view.fire(view.text('Note'), 'dblclick')
    assert.equal(Boolean(view.container.querySelector('textarea')), allowed, `${name} note`)
    await view.fire(view.text('Flow'), 'dblclick')
    assert.equal(
      Boolean(view.container.querySelector('input[aria-label="Title"]')),
      allowed,
      `${name} section title`,
    )
    await view.unmount()
  }
})

test('a chat page offers a Viewer no "Add to design"', async () => {
  for (const [name, allowed] of ROLES) {
    role = name
    addToDesign = false
    const view = await mount(
      createElement(ArtifactView, {
        teamId: 'team-1',
        artifactId: 'artifact-1',
        onAskAgent: () => undefined,
        onOpenDesign: () => undefined,
      }),
    )

    assert.equal(addToDesign, allowed, name)
    await view.unmount()
  }
})

test('undo and redo do nothing once the role drops to Viewer', async () => {
  role = 'EDITOR'
  const view = await openDesign()
  const become = (name: string) => {
    role = name

    return view.render(designCanvas())
  }
  const press = (type: string, key: string, init: Record<string, boolean> = {}) =>
    act(async () => {
      document.body.dispatchEvent(
        new dom.KeyboardEvent(type, { key, code: key, bubbles: true, ...init }) as never,
      )
      await new Promise((done) => setTimeout(done, 50))
    })
  const undo = () => press('keydown', 'z', { metaKey: true })
  const redo = () => press('keydown', 'z', { metaKey: true, shiftKey: true })

  await view.fire(view.text('Note'), 'contextmenu')
  await press('keydown', 'Delete')
  await press('keyup', 'Delete')
  assert.equal(Boolean(view.text('Note')), false, 'deleted')

  await become('VIEWER')
  await undo()
  assert.equal(Boolean(view.text('Note')), false, 'Viewer undo')

  // The same keys still work for an Editor, so the history was there all along.
  await become('EDITOR')
  await undo()
  assert.equal(Boolean(view.text('Note')), true, 'Editor undo')

  await become('VIEWER')
  await redo()
  assert.equal(Boolean(view.text('Note')), true, 'Viewer redo')
  await view.unmount()
})
