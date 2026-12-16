import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window({ url: 'http://localhost/' })

class AlwaysIntersecting {
  private readonly callback: (entries: { isIntersecting: boolean }[]) => void

  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.callback = callback
  }

  observe() {
    this.callback([{ isIntersecting: true }])
  }

  unobserve() {
    return null
  }

  disconnect() {
    return null
  }

  takeRecords() {
    return []
  }
}

Object.defineProperty(dom, 'IntersectionObserver', {
  configurable: true,
  writable: true,
  value: AlwaysIntersecting,
})

const fakeBBox = () => ({ x: 0, y: 0, width: 100, height: 24 })

for (const name of [
  'Element',
  'SVGElement',
  'SVGGraphicsElement',
  'SVGTextContentElement',
  'SVGTextElement',
]) {
  const ctor = Reflect.get(dom, name) as { prototype?: object } | undefined

  if (ctor?.prototype) {
    Object.defineProperty(ctor.prototype, 'getBBox', { configurable: true, value: fakeBBox })
  }
}

const browser: Record<string, unknown> = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
  IntersectionObserver: AlwaysIntersecting,
  ResizeObserver: class {
    observe() {
      return null
    }
    disconnect() {
      return null
    }
  },
}

for (const key of Object.getOwnPropertyNames(dom)) {
  if (!(key in globalThis)) browser[key] = Reflect.get(dom, key)
}
for (const [key, value] of Object.entries(browser)) {
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
}

const { createRoot } = await import('react-dom/client')
const { ThemeContext } = await import('../../hooks/useTheme')
const { MessageResponse } = await import('./MessageResponse')

const THEME_DARK = {
  preference: 'dark' as const,
  resolved: 'dark' as const,
  setPreference: () => null,
}

test('plain wheel over a rendered Mermaid diagram in MessageResponse does not prevent chat scrolling', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(
          ThemeContext.Provider,
          { value: THEME_DARK },
          createElement(MessageResponse, {
            streaming: false,
            children: '```mermaid\nsequenceDiagram\n  Alice->>Bob: Hello\n```',
          }),
        ),
      )
    })

    let diagramNode: Element | null = null

    for (let attempt = 0; attempt < 40 && !diagramNode; attempt++) {
      await act(async () => {
        await new Promise((done) => setTimeout(done, 25))
      })
      diagramNode = container.querySelector(
        '[data-streamdown="mermaid-block"] .actor, [data-testid="mermaid-preview-button"] .actor',
      )
    }

    assert.ok(diagramNode, 'MessageResponse renders the Mermaid diagram')
    const wheel = new dom.WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })

    diagramNode.dispatchEvent(wheel)
    assert.equal(
      wheel.defaultPrevented,
      false,
      'plain wheel over an inline Mermaid diagram must not be prevented',
    )
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
