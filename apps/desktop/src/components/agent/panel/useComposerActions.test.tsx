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

const takeBack = async () => ({ text: 'retracted', filePaths: [] })

async function mount(retract = takeBack) {
  const host = document.createElement('div')
  const sent: [string, string[]][] = []
  let actions!: ReturnType<typeof useComposerActions>

  function Editor({ draftKey = 'A' }: { draftKey?: string }) {
    const state = useComposerState({
      hero: false,
      readOnly: false,
      streaming: false,
      autoFocus: false,
    })

    actions = useComposerActions(state, {
      draftKey,
      readOnly: false,
      streaming: false,
      onSend: (text, files) => {
        sent.push([text, files])

        return true
      },
      recall: { history: ['older', 'wrapped message'], retract },
    })

    return createElement('div', {
      ref: state.ref,
      contentEditable: true,
      onKeyDown: actions.onKeyDown,
      onInput: state.syncEmpty,
      onCompositionStart: state.onCompositionStart,
      onCompositionEnd: state.onCompositionEnd,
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

  return {
    editor,
    key,
    sent,
    switchDraft: () => act(async () => root.render(createElement(Editor, { draftKey: 'B' }))),
    actions: () => actions,
    unmount: () => act(() => root.unmount()),
  }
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

async function pendingPaste() {
  const pane = await mount()
  const local = spyOn(api, 'getPathForFile').mockReturnValue('')
  const dirs = spyOn(api, 'attachmentDirectoryPaths').mockResolvedValue([])
  const save = spyOn(api, 'savePastedAttachments')
  const paste = async () => {
    const result = Promise.withResolvers<string[]>()

    save.mockReturnValueOnce(result.promise)
    await act(async () => {
      const file = new File(['png'], 'screenshot.png', { type: 'image/png' })

      pane.actions().onPaste({
        preventDefault: () => {},
        clipboardData: { files: [file], items: [] },
      } as unknown as React.ClipboardEvent<HTMLDivElement>)
    })

    return result
  }

  return {
    ...pane,
    save,
    paste,
    cleanup: async () => {
      local.mockRestore()
      dirs.mockRestore()
      save.mockRestore()
      await pane.unmount()
    },
  }
}

for (const method of ['Enter', 'button']) {
  test(`${method} waits for local paste preparation and submits exactly once`, async () => {
    const pane = await pendingPaste()

    try {
      pane.editor.textContent = 'look'
      const first = await pane.paste()
      const second = method === 'button' ? await pane.paste() : null

      await act(async () => {
        if (method === 'Enter') pane.key('Enter')
        else pane.actions().submit()
        pane.key('Enter')
        second?.resolve(['/second.png'])
      })
      await act(async () => first.resolve(['/first.png']))
      if (second)
        assert.deepEqual(pane.sent, [['look [Image #1] [Image #2]', ['/first.png', '/second.png']]])
      else assert.deepEqual(pane.sent, [['look [Image #1]', ['/first.png']]])
    } finally {
      await pane.cleanup()
    }
  })
}

test('failed paste keeps the draft and retry needs a fresh submit', async () => {
  const pane = await pendingPaste()

  try {
    pane.editor.textContent = 'draft'
    const image = await pane.paste()

    await act(async () => {
      pane.key('Enter')
      image.reject(new Error('disk full'))
    })
    assert.equal(pane.actions().pastes.items[0]?.status, 'failed')
    pane.save.mockResolvedValueOnce(['/retry.png'])
    await act(async () => pane.actions().pastes.retry(0))
    assert.deepEqual(pane.sent, [])
    await act(async () => pane.actions().submit())
    assert.deepEqual(pane.sent, [['draft [Image #1]', ['/retry.png']]])
  } finally {
    await pane.cleanup()
  }
})

test('removing a paste cancels the waiting send and ignores late completion', async () => {
  const pane = await pendingPaste()

  try {
    pane.editor.textContent = 'draft'
    const image = await pane.paste()

    await act(async () => {
      pane.key('Enter')
      pane.actions().pastes.remove(0)
      image.resolve(['/ignored.png'])
    })
    assert.deepEqual(pane.sent, [])
    assert.equal(pane.actions().pastes.items.length, 0)
    await act(async () => pane.actions().submit())
    assert.deepEqual(pane.sent, [['draft', []]])
  } finally {
    await pane.cleanup()
  }
})

test('changing conversations cancels a deferred send and ignores the old clipboard result', async () => {
  const pane = await pendingPaste()

  try {
    const img = await pane.paste()

    await act(async () => pane.actions().submit())
    assert.equal(pane.actions().pastes.waiting, true)
    await pane.switchDraft()
    pane.editor.replaceChildren('other draft')
    await act(async () => img.resolve(['/late.png']))
    assert.deepEqual(pane.sent, [])
    assert.equal(pane.editor.textContent, 'other draft')
    assert.equal(pane.actions().pastes.items.length, 0)
    assert.equal(pane.actions().pastes.waiting, false)
  } finally {
    await pane.cleanup()
  }
})

test('typing after requesting send keeps the edited draft and preserves the paste position', async () => {
  const pane = await pendingPaste()

  try {
    pane.editor.textContent = 'before'
    const img = await pane.paste()

    await act(async () => {
      pane.actions().submit()
      pane.editor.append('after')
      pane.actions().pastes.edited()
      img.resolve(['/late.png'])
    })
    assert.deepEqual(pane.sent, [])
    await act(async () => pane.actions().submit())
    assert.deepEqual(pane.sent, [['before [Image #1] after', ['/late.png']]])
  } finally {
    await pane.cleanup()
  }
})

for (const key of ['ArrowUp', 'Escape']) {
  test(`${key} preserves a pending image-only paste`, async () => {
    const pane = await pendingPaste()

    try {
      const image = await pane.paste()

      window.getSelection()?.collapse(pane.editor, 0)
      await act(async () => void pane.key(key))
      await act(async () => image.resolve(['/first.png']))
      await act(async () => pane.actions().submit())
      assert.deepEqual(pane.sent, [['[Image #1]', ['/first.png']]])
    } finally {
      await pane.cleanup()
    }
  })
}

test('Escape that ends an IME composition takes nothing back; the next one does', async () => {
  let retracts = 0
  const pane = await mount(() => {
    retracts++

    return takeBack()
  })
  const { editor } = pane
  const fire = (type: string) =>
    act(async () => void editor.dispatchEvent(new window.Event(type, { bubbles: true })))
  const escapeAt = (timeStamp: number, composing = false) =>
    act(async () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })

      // The input method's own keydown carries `isComposing` and 229.
      for (const [key, value] of Object.entries({
        timeStamp,
        isComposing: composing,
        keyCode: composing ? 229 : 27,
      }))
        Object.defineProperty(event, key, { value })
      editor.dispatchEvent(event)
    })

  try {
    await fire('compositionstart')
    editor.textContent = 'ㄋㄧ'
    await fire('input')
    await escapeAt(1000, true)
    // This input method drops what was composed, so the box is empty again.
    editor.textContent = ''
    await fire('compositionend')
    assert.equal(retracts, 0)
    // macOS sends the same press again once the composition has ended.
    await escapeAt(1000)
    assert.equal(retracts, 0)
    await escapeAt(1060)
    assert.equal(retracts, 1)
    assert.equal(editor.textContent, 'retracted')
  } finally {
    await pane.unmount()
  }
})
