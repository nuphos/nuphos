import assert from 'node:assert/strict'

import { test } from 'bun:test'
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

// Chromium ignores focus() on an element that is not rendered; happy-dom does not.
const focus = dom.HTMLElement.prototype.focus

dom.HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
  if (this.checkVisibility()) focus.call(this, options)
}

const { useComposerState } = await import('./useComposerState')
const { createRoot } = await import('react-dom/client')

/** A pane holding a button and the composer, shown or hidden as a workspace pane is. */
function Pane({
  autoFocus,
  hidden,
  streaming = false,
  focusKey = 'chat-a',
}: {
  autoFocus: boolean
  hidden: boolean
  streaming?: boolean
  focusKey?: string
}) {
  const state = useComposerState({
    hero: false,
    readOnly: false,
    streaming,
    autoFocus,
    focusKey,
  })

  return createElement(
    'div',
    { style: hidden ? { display: 'none' } : undefined },
    createElement('button', { id: 'clicked' }, 'Clicked'),
    createElement('textarea', { id: 'comment' }),
    createElement('div', { id: 'composer', ref: state.ref, contentEditable: true, tabIndex: 0 }),
  )
}

function mount() {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)
  const render = async (props: Parameters<typeof Pane>[0]) => {
    await act(async () => {
      root.render(createElement(Pane, props))
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
  }

  return { render, unmount: () => act(() => root.unmount()) }
}

// #5447: a chat opened from the sidebar mounts its composer in a pane still hidden while the
// chat's kind loads; once the pane is shown in front, the composer takes the keyboard.
test('a composer opened in a hidden pane takes the keyboard when the pane is shown', async () => {
  const pane = mount()

  await pane.render({ autoFocus: false, hidden: true })
  await pane.render({ autoFocus: true, hidden: false })
  assert.equal(document.activeElement?.id, 'composer')
  await pane.unmount()
})

// #5692: a task opened right after a restart can mount its composer hidden with autoFocus
// already on; it still takes the keyboard once the pane is shown.
test('a composer mounted hidden with autoFocus on takes the keyboard when shown', async () => {
  const pane = mount()

  await pane.render({ autoFocus: true, hidden: true })
  await pane.render({ autoFocus: true, hidden: false })
  assert.equal(document.activeElement?.id, 'composer')
  await pane.unmount()
})

test('clicking into a pane in the background keeps what was clicked', async () => {
  const pane = mount()

  await pane.render({ autoFocus: false, hidden: false })
  ;(document.getElementById('clicked') as HTMLButtonElement).focus()
  await pane.render({ autoFocus: true, hidden: false })
  assert.equal(document.activeElement?.id, 'clicked')
  await pane.unmount()
})

test('a pane opened hidden, then shown in the background, keeps what a click focused', async () => {
  const pane = mount()

  await pane.render({ autoFocus: false, hidden: true })
  await pane.render({ autoFocus: false, hidden: false })
  ;(document.getElementById('clicked') as HTMLButtonElement).focus()
  await pane.render({ autoFocus: true, hidden: false })
  assert.equal(document.activeElement?.id, 'clicked')
  await pane.unmount()
})

// A Task still loading, or a reply ending, must not take the caret from a comment being typed.
test('a composer leaves the keyboard in a field being typed in when a reply ends', async () => {
  const pane = mount()

  await pane.render({ autoFocus: true, hidden: false, streaming: true })
  ;(document.getElementById('comment') as HTMLTextAreaElement).focus()
  await pane.render({ autoFocus: true, hidden: false, streaming: false })
  assert.equal(document.activeElement?.id, 'comment')
  await pane.unmount()
})

test('a pane shown while a comment is being typed beside it leaves the keyboard there', async () => {
  const pane = mount()
  const comment = document.createElement('textarea')

  document.body.append(comment)
  await pane.render({ autoFocus: true, hidden: true })
  comment.focus()
  await pane.render({ autoFocus: true, hidden: false })
  assert.equal(document.activeElement, comment)
  comment.remove()
  await pane.unmount()
})

// Switching chats by keyboard hides the field left behind, which still has focus on that frame.
test('a composer takes the keyboard from a textarea the chat switch hid', async () => {
  const pane = mount()
  const left = document.createElement('textarea')

  document.body.append(left)
  await pane.render({ autoFocus: true, hidden: false })
  left.focus()
  left.style.display = 'none'
  await pane.render({ autoFocus: true, hidden: false, focusKey: 'chat-b' })
  assert.equal(document.activeElement?.id, 'composer')
  left.remove()
  await pane.unmount()
})
