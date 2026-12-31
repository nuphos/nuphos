import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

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

async function mount(element: ReactElement) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  const themed = createElement(
    ThemeContext.Provider,
    { value: { resolved: 'light' } as never },
    element,
  )

  await act(async () => root.render(themed))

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

test('an open diagram offers a Viewer no edit mode or rename', async () => {
  const initial = {
    id: 'diagram-1',
    teamId: 'team-1',
    name: 'Example',
    nodes: [],
    views: [{ id: 'view-1', name: 'Structure', edges: [] }],
    ...stamps,
  }

  for (const [name, allowed] of ROLES) {
    role = name
    const view = await mount(createElement(DiagramCanvas, { teamId: 'team-1', initial }))

    await view.fire(view.button('2D'), 'click')
    assert.equal(Boolean(view.button('Edit')), allowed, name)
    assert.equal(view.container.querySelector('input')!.readOnly, !allowed, name)
    await view.unmount()
  }
})

test('an open design offers a Viewer no tools, history or title editing', async () => {
  const initial = {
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
          {
            id: 'section-1',
            type: 'section',
            title: 'Flow',
            x: 0,
            y: 200,
            width: 400,
            height: 300,
          },
        ],
      },
    ],
    ...stamps,
  } as const

  for (const [name, allowed] of ROLES) {
    role = name
    const view = await mount(
      createElement(DesignCanvas, { teamId: 'team-1', initial: structuredClone(initial) as never }),
    )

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
