import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

// FitAddon derives the row count from the computed height of the element xterm
// was opened into, and `border-box` keeps that element's own padding inside
// that height. A padded host therefore reports more rows than it can show and
// `overflow-hidden` cuts the last one off (#5499), so nothing between xterm and
// the measured box may carry padding.
const opened: { element: Element; className: string }[] = []

mock.module('@xterm/xterm/css/xterm.css', () => ({}))
mock.module('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}))
mock.module('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: Record<string, unknown> = {}
    element: Element | undefined
    loadAddon() {}
    open(element: Element) {
      this.element = element
      opened.push({ element, className: element.className })
    }
    onData() {
      return { dispose() {} }
    }
    write(_data: string, done?: () => void) {
      done?.()
    }
    writeln() {}
    focus() {}
    dispose() {}
  },
}))
mock.module('../hooks/useTheme', () => ({ useTheme: () => ({ resolved: 'dark' }) }))
mock.module('../hooks/useWorkspaceTab', () => ({
  useWorkspaceTab: () => ({ tabId: 'tab-1', isActive: true, conversationId: 'conversation-1' }),
}))

function setUpDom() {
  const dom = new Window()
  const values: Record<string, unknown> = {
    window: dom,
    document: dom.document,
    HTMLElement: dom.HTMLElement,
    Element: dom.Element,
    Node: dom.Node,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    sessionStorage: dom.sessionStorage,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    IS_REACT_ACT_ENVIRONMENT: true,
  }

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  // The preload bridge the shell API calls through.
  Object.assign(dom, {
    api: {
      localTerminalStart: async () => ({ shell: '/bin/bash' }),
      localTerminalReplay: async () => {},
      localTerminalResize: async () => {},
      localTerminalClose: async () => {},
      onLocalTerminalEvent: () => () => {},
    },
  })

  return dom
}

test('xterm is opened into an element without padding of its own', async () => {
  const dom = setUpDom()
  const { createRoot } = await import('react-dom/client')
  const { LocalTerminalView } = await import('./LocalTerminalView')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  await act(async () => {
    createRoot(container as unknown as HTMLElement).render(createElement(LocalTerminalView, {}))
  })

  const host = opened.at(0)

  assert.ok(host, 'the view opens a terminal')
  assert.doesNotMatch(
    host.className,
    /(?:^|\s)-?p[btlrxy]?-/,
    'the measured host carries no padding',
  )
})
