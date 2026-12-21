import assert from 'node:assert/strict'

import { spyOn, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'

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

const { useComposerState } = await import('./useComposerState')
const { useComposerActions } = await import('./useComposerActions')
const { createRoot } = await import('react-dom/client')
const { api } = await import('../../../api')

async function mount() {
  const host = document.createElement('div')
  const sent: [string, string[]][] = []
  let actions!: ReturnType<typeof useComposerActions>

  function Editor() {
    const state = useComposerState({
      hero: false,
      readOnly: false,
      streaming: false,
      autoFocus: false,
    })

    actions = useComposerActions(state, {
      readOnly: false,
      streaming: false,
      onSend: (text, files) => {
        sent.push([text, files])

        return true
      },
      recall: { history: ['older', 'wrapped message'], retract: () => null },
    })

    return createElement('div', {
      ref: state.ref,
      contentEditable: true,
      onKeyDown: actions.onKeyDown,
    })
  }

  document.body.append(host)
  const root = createRoot(host)

  await act(async () => root.render(createElement(Editor)))
  const editor = host.firstElementChild as HTMLDivElement
  const key = (value: string) =>
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }),
    )

  return { editor, key, sent, actions: () => actions, unmount: () => act(() => root.unmount()) }
}

for (const method of ['Enter', 'button']) {
  test(`${method} sends the last image with its text as soon as its chip appears`, async () => {
    const pane = await mount()
    const picker = spyOn(api, 'selectLocalFile').mockResolvedValue(['/test.png'])

    try {
      pane.editor.textContent = 'look'
      await act(async () => {
        pane.actions().selectAttachment()
        await Promise.resolve()
        if (method === 'Enter') pane.key('Enter')
        else pane.actions().submit()
        pane.key('Enter')
      })
      assert.deepEqual(pane.sent, [['look [Image #1]', ['/test.png']]])
      assert.equal(pane.editor.textContent, '')
    } finally {
      picker.mockRestore()
      await pane.unmount()
    }
  })
}

test('Up moves into a leading blank line', async () => {
  const pane = await mount()
  const { editor, key } = pane

  try {
    editor.innerHTML = '<br>draft'
    window.getSelection()?.collapse(editor, 1)
    assert.equal(key('ArrowUp'), true)
    assert.equal(editor.textContent, 'draft')
  } finally {
    await pane.unmount()
  }
})

test('Up recalls from an empty editor but keeps a wrapped recalled message', async () => {
  const pane = await mount()
  const { editor, key } = pane

  try {
    window.getSelection()?.collapse(editor, 0)
    await act(async () => {
      assert.equal(key('ArrowUp'), false)
    })
    assert.equal(editor.textContent, 'wrapped message')
    const rows = [new DOMRect(0, 0, 80, 18), new DOMRect(0, 24, 50, 18)]
    const layout = spyOn(Range.prototype, 'getClientRects').mockImplementation(function (
      this: Range,
    ) {
      const rects = this.collapsed ? [] : rows

      return Object.assign(rects, { item: (i: number) => rects[i] ?? null })
    })

    try {
      assert.equal(key('ArrowUp'), true)
      assert.equal(editor.textContent, 'wrapped message')
    } finally {
      layout.mockRestore()
    }
  } finally {
    await pane.unmount()
  }
})
