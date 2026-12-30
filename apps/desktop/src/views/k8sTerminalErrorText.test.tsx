import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

const written: string[] = []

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
    loadAddon() {}
    open() {}
    onData() {
      return { dispose() {} }
    }
    write(_data: string, done?: () => void) {
      done?.()
    }
    writeln(line: string) {
      written.push(line)
    }
    focus() {}
    dispose() {}
  },
}))
mock.module('../hooks/useTheme', () => ({ useTheme: () => ({ resolved: 'dark' }) }))

const dom = new Window()
const browser: Record<string, unknown> = {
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

const refuse = () =>
  Promise.reject(new Error("Error invoking remote method 'shell:start': Error: Not allowed here"))

for (const name of ['pod', 'local'])
  test(`${name} terminal: a refused start is written readably`, async () => {
    for (const [key, value] of Object.entries(browser))
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    Reflect.set(
      dom,
      'api',
      new Proxy(
        {},
        {
          get: (_target, method: string) => (method.startsWith('on') ? () => () => {} : refuse),
        },
      ),
    )
    const { createRoot } = await import('react-dom/client')
    const { KubeContextContext } = await import('../hooks/useKubeContext')
    const { WorkspaceTabContext } = await import('../hooks/useWorkspaceTab')
    const { PodTerminalView } = await import('../components/PodTerminalView')
    const { LocalTerminalView } = await import('./LocalTerminalView')
    const view =
      name === 'pod'
        ? createElement(PodTerminalView, { namespace: 'shop', pod: 'web', container: 'web' })
        : createElement(LocalTerminalView, {})
    const container = dom.document.createElement('div')

    dom.document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)

    written.length = 0
    await act(async () => {
      root.render(
        createElement(
          KubeContextContext.Provider,
          { value: 'demo' },
          createElement(
            WorkspaceTabContext.Provider,
            { value: { tabId: 'tab', refreshKey: 0, pollTick: 0, isActive: true } },
            view,
          ),
        ),
      )
    })
    // The session starts on a later macrotask, after the effects have run.
    await act(async () => {
      for (let turn = 0; turn < 100 && written.length === 0; turn++)
        await new Promise((resolve) => setTimeout(resolve, 20))
    })
    const output = written.join('\n')

    act(() => root.unmount())
    assert.ok(!output.includes('Error invoking remote method'), output)
    assert.ok(output.includes('Not allowed here'), output)
  })
