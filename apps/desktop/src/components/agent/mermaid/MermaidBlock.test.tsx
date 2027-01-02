import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const dom = new Window()
let zoomCallback: ((step: 'in' | 'out' | 'reset') => void) | null = null
const copied: string[] = []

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
let invalidAttempts = 0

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
        async render(id: string, source: string) {
          if (source.includes('INVALID')) {
            invalidAttempts += 1
            throw new Error('Parse error')
          }
          renderedThemes.push(config?.theme ?? 'default')

          return {
            svg: `<svg id="${id}" viewBox="0 0 400 200"><style>#${id} text{fill:#fff;}</style><text>${source.slice(0, 12)}</text></svg>`,
          }
        },
      }
    },
  },
}))

const { ThemeContext } = await import('../../../hooks/useTheme')
const { MermaidBlock } = await import('./MermaidBlock')
const { createRoot } = await import('react-dom/client')

const LIGHT_THEME = {
  preference: 'light' as const,
  resolved: 'light' as const,
  setPreference: () => null,
}

test('streaming and failed Mermaid blocks stay code blocks silently and cache failures', async () => {
  invalidAttempts = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(
          ThemeContext.Provider,
          { value: LIGHT_THEME },
          createElement(MermaidBlock, {
            code: 'graph LR\nA-->B',
            language: 'mermaid',
            isIncomplete: true,
          }),
        ),
      )
    })
    assert.equal(container.querySelector('[data-testid="mermaid-block"]'), null)
    assert.ok(container.querySelector('[data-streamdown="code-block"]'))

    const renderInvalid = () =>
      createElement(
        ThemeContext.Provider,
        { value: LIGHT_THEME },
        createElement(MermaidBlock, {
          code: 'INVALID syntax once',
          language: 'mermaid',
          isIncomplete: false,
        }),
      )

    await act(async () => {
      root.render(renderInvalid())
    })
    assert.equal(container.querySelector('[data-testid="mermaid-block"]'), null)
    assert.ok(container.querySelector('[data-streamdown="code-block"]'))
    assert.equal(invalidAttempts, 1)

    // Remounting the same invalid block hits the cached failure instead of re-parsing.
    await act(async () => {
      root.render(createElement('div'))
    })
    await act(async () => {
      root.render(renderInvalid())
    })
    assert.equal(invalidAttempts, 1)
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

test('inline card scopes SVG ids, lazy-mounts lightbox, and supports zoom, shortcuts and copy', async () => {
  copied.length = 0
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  try {
    await act(async () => {
      root.render(
        createElement(
          ThemeContext.Provider,
          { value: LIGHT_THEME },
          createElement(MermaidBlock, {
            code: 'flowchart LR\nStart-->End',
            language: 'mermaid',
            isIncomplete: false,
          }),
        ),
      )
    })
    const card = container.querySelector('[data-testid="mermaid-block"]')

    assert.ok(card, 'renders inline mermaid card')
    assert.equal(renderedThemes.at(-1), 'default')
    assert.equal(
      dom.document.querySelector('[data-testid="mermaid-lightbox"]'),
      null,
      'lightbox is not mounted while closed',
    )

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
    await act(() => new Promise((done) => setTimeout(done, 20)))
    assert.ok(dom.document.activeElement === lightbox, 'focus rests on the dialog')
    assert.equal(
      lightbox.querySelectorAll('[tabindex]:not([tabindex="-1"], button, span)').length,
      0,
    )

    const inlineSvgId = preview.querySelector('svg')?.getAttribute('id')
    const lightboxSvgId = lightbox.querySelector('svg')?.getAttribute('id')

    assert.ok(inlineSvgId && lightboxSvgId, 'both SVGs have ids')
    assert.notEqual(inlineSvgId, lightboxSvgId, 'inline and lightbox SVG ids do not collide')

    const zoomIn = lightbox.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement
    const zoomOut = lightbox.querySelector('button[aria-label="Zoom out"]') as HTMLButtonElement
    const resetBtn = lightbox.querySelector('button[aria-label="Zoom to fit"]') as HTMLButtonElement
    const copyBtn = lightbox.querySelector('button[aria-label="Copy source"]') as HTMLButtonElement

    // A scrollbar at Fit would shrink the size Fit is measured from, and the diagram would flicker.
    const overflow = () =>
      lightbox
        .querySelector('[data-testid="mermaid-lightbox-viewport"]')
        ?.className.match(/overflow-\w+/)?.[0]

    assert.equal(resetBtn.textContent, '100%')
    assert.equal(zoomOut.disabled, true)
    assert.equal(overflow(), 'overflow-hidden')

    await act(async () => {
      zoomIn.click()
    })
    assert.equal(resetBtn.textContent, '150%')
    assert.equal(zoomOut.disabled, false)
    assert.equal(overflow(), 'overflow-auto')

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
    assert.equal(
      dom.document.querySelector('[data-testid="mermaid-lightbox"]'),
      null,
      'lightbox unmounts after close',
    )
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})
