import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
let zoomCallback: ((step: 'in' | 'out' | 'reset') => void) | null = null
const copied: string[] = []

dom.document.documentElement.className = 'light'
Object.defineProperty(dom, 'api', {
  configurable: true,
  value: {
    claimPageZoomKeys: (cb: (step: 'in' | 'out' | 'reset') => void) => {
      zoomCallback = cb

      return () => {
        if (zoomCallback === cb) zoomCallback = null
      }
    },
  },
})
Object.defineProperty(dom.navigator, 'clipboard', {
  configurable: true,
  value: {
    writeText: async (text: string) => {
      copied.push(text)
    },
  },
})

const browser: Record<string, unknown> = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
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

const renderedThemes: string[] = []

mock.module('@streamdown/mermaid', () => ({
  mermaid: {
    name: 'mermaid',
    type: 'diagram',
    language: 'mermaid',
    getMermaid(config?: { theme?: string }) {
      return {
        initialize() {
          return null
        },
        async render(_id: string, source: string) {
          if (source.includes('INVALID')) throw new Error('Parse error')
          renderedThemes.push(config?.theme ?? 'default')

          return {
            svg: `<svg viewBox="0 0 400 200"><text>${source.slice(0, 12)}</text></svg>`,
          }
        },
      }
    },
  },
}))

const { MermaidBlock } = await import('./MermaidBlock')
const { createRoot } = await import('react-dom/client')

test('streaming and failed Mermaid blocks stay code blocks silently', async () => {
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(MermaidBlock, {
          code: 'graph LR\nA-->B',
          language: 'mermaid',
          isIncomplete: true,
        }),
      )
    })
    assert.equal(container.querySelector('[data-testid="mermaid-block"]'), null)
    assert.ok(container.querySelector('[data-streamdown="code-block"]'))

    await act(async () => {
      root.render(
        createElement(MermaidBlock, {
          code: 'INVALID syntax',
          language: 'mermaid',
          isIncomplete: false,
        }),
      )
    })
    assert.equal(container.querySelector('[data-testid="mermaid-block"]'), null)
    assert.ok(container.querySelector('[data-streamdown="code-block"]'))
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test('inline card does not capture plain wheel and fullscreen supports zoom, shortcuts and copy', async () => {
  copied.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(MermaidBlock, {
          code: 'flowchart LR\nStart-->End',
          language: 'mermaid',
          isIncomplete: false,
        }),
      )
    })
    const card = container.querySelector('[data-testid="mermaid-block"]')

    assert.ok(card, 'renders inline mermaid card')
    assert.equal(renderedThemes.at(-1), 'default')

    const preview = container.querySelector(
      '[data-testid="mermaid-preview-button"]',
    ) as HTMLButtonElement | null

    assert.ok(preview)
    const wheel = new dom.WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })

    preview.dispatchEvent(wheel)
    assert.equal(wheel.defaultPrevented, false, 'plain wheel scrolls chat without capture')

    await act(async () => {
      preview.click()
    })
    const lightbox = dom.document.querySelector('[data-testid="mermaid-lightbox"]')

    assert.ok(lightbox, 'clicking diagram opens fullscreen lightbox')
    assert.ok(zoomCallback, 'fullscreen claims Cmd/Ctrl zoom keys')

    const zoomIn = lightbox.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement
    const zoomOut = lightbox.querySelector('button[aria-label="Zoom out"]') as HTMLButtonElement
    const resetBtn = lightbox.querySelector('button[aria-label="Zoom to fit"]') as HTMLButtonElement
    const copyBtn = lightbox.querySelector('button[aria-label="Copy source"]') as HTMLButtonElement

    assert.equal(resetBtn.textContent, '100%')
    assert.equal(zoomOut.disabled, true)

    await act(async () => {
      zoomIn.click()
    })
    assert.equal(resetBtn.textContent, '150%')
    assert.equal(zoomOut.disabled, false)

    await act(async () => {
      zoomCallback?.('in')
    })
    assert.equal(resetBtn.textContent, '225%')

    await act(async () => {
      resetBtn.click()
    })
    assert.equal(resetBtn.textContent, '100%')

    await act(async () => {
      copyBtn.click()
    })
    assert.deepEqual(copied, ['flowchart LR\nStart-->End'])

    const closeBtn = lightbox.querySelector(
      'button[aria-label="Close preview"]',
    ) as HTMLButtonElement

    await act(async () => {
      closeBtn.click()
    })
    assert.equal(zoomCallback, null, 'closing releases zoom keys')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
