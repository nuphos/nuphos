import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

import type { ReactElement } from 'react'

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

// React reads the DOM it runs in once, on import.
const { createRoot } = await import('react-dom/client')
const { Position, ReactFlowProvider, useReactFlowStoreApi } = await import('@xyflow/react')
const { FlowLinkEdge } = await import('./edges')
const { Toolbar } = await import('./Toolbar')

async function mount(element: ReactElement) {
  const container = document.createElement('div')

  document.body.append(container)
  const root = createRoot(container)

  await act(async () => root.render(element))

  return {
    container,
    escape: (field: Element, init: { keyCode: number; isComposing: boolean; timeStamp: number }) =>
      act(async () => {
        const event = new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })

        for (const [key, value] of Object.entries(init))
          Object.defineProperty(event, key, { value })
        field.dispatchEvent(event as never)
      }),
    type: (field: HTMLInputElement, text: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          text,
        )
        field.dispatchEvent(new dom.Event('input', { bubbles: true }) as never)
      }),
    unmount: () => act(async () => root.unmount()),
  }
}

/** The edge draws its label in the canvas's label layer; this stands up that layer alone. */
function LabelLayer() {
  const { optionsStore } = useReactFlowStoreApi()

  return createElement('div', {
    ref: (el: HTMLDivElement | null) => {
      if (el && optionsStore.getState().domNode !== el) optionsStore.setState({ domNode: el })
    },
    children: createElement('div', { className: 'react-flow__edgelabel-renderer' }),
  })
}

test('Escape that ends an IME composition keeps a link label open, and the next one cancels it', async () => {
  const saved: string[] = []
  const { container, escape, type, unmount } = await mount(
    createElement(
      ReactFlowProvider,
      null,
      createElement(LabelLayer),
      createElement(
        'svg',
        null,
        createElement(FlowLinkEdge, {
          id: 'link1',
          source: 'a',
          target: 'b',
          sourceX: 0,
          sourceY: 0,
          targetX: 100,
          targetY: 0,
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          data: { label: 'Next', onLabelChange: (label: string) => saved.push(label) },
        }),
      ),
    ),
  )

  await act(async () => {
    container
      .querySelector('span')!
      .dispatchEvent(new dom.MouseEvent('dblclick', { bubbles: true }) as never)
  })
  const field = container.querySelector('input')!

  await type(field, 'Next step')

  // macOS sends the press that ends a composition twice, the second time as a plain Escape.
  await escape(field, { keyCode: 229, isComposing: true, timeStamp: 1000 })
  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 1000 })
  assert.equal(container.querySelector('input')?.value, 'Next step')

  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 1060 })
  assert.equal(container.querySelectorAll('input').length, 0)
  assert.equal(container.querySelector('span')!.textContent, 'Next')
  assert.deepEqual(saved, [])

  await unmount()
})

test('Escape that ends an IME composition keeps the design name open, and the next one cancels it', async () => {
  const saved: string[] = []
  const nothing = () => undefined
  const { container, escape, type, unmount } = await mount(
    createElement(Toolbar, {
      canEdit: true,
      name: 'Onboarding',
      onRename: (name: string) => saved.push(name),
      pages: [],
      pageId: 'page1',
      onSelectPage: nothing,
      onAddPage: nothing,
      onRenamePage: nothing,
      onDuplicatePage: nothing,
      onDeletePage: nothing,
      tool: 'select',
      onTool: nothing,
      shape: 'rect',
      onShape: nothing,
      framePreset: 'mobile',
      onFramePreset: nothing,
      inkColor: '#000000',
      onInkColor: nothing,
      canUndo: false,
      canRedo: false,
      onUndo: nothing,
      onRedo: nothing,
      saveState: 'saved',
    }),
  )
  const name = () => container.querySelector('button[title="Rename design"]')

  await act(async () => {
    name()!.dispatchEvent(new dom.MouseEvent('click', { bubbles: true }) as never)
  })
  const field = container.querySelector('input')!

  await type(field, 'Onboarding screens')

  await escape(field, { keyCode: 229, isComposing: true, timeStamp: 2000 })
  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 2000 })
  assert.equal(container.querySelector('input')?.value, 'Onboarding screens')

  await escape(field, { keyCode: 27, isComposing: false, timeStamp: 2060 })
  assert.equal(container.querySelectorAll('input').length, 0)
  assert.equal(name()!.textContent, 'Onboarding')
  assert.deepEqual(saved, [])

  await unmount()
})
