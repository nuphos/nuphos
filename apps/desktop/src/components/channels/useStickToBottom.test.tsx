import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef } from 'react'

// A chat 500px tall; `height` is how tall its posts are. Setting `scrollTop` here fires no scroll
// event, as in a browser until its next frame.
async function chat(during: (scroller: HTMLElement, render: () => Promise<void>) => Promise<void>) {
  const dom = new Window()
  const values = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    ResizeObserver: dom.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const original = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  Object.defineProperties(dom.HTMLElement.prototype, {
    scrollHeight: { configurable: true, get: () => chat.height },
    clientHeight: { configurable: true, get: () => 500 },
  })
  const { useStickToBottom } = await import('./useStickToBottom')
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div') as unknown as HTMLElement
  const root = createRoot(host)
  let renders = 0
  const Chat = ({ n }: { n: number }) => {
    const ref = useRef<HTMLDivElement>(null)

    useStickToBottom(ref, null, [])

    return createElement('div', { ref }, createElement('div', null, String(n)))
  }
  const render = () => act(() => root.render(createElement(Chat, { n: renders++ })))

  try {
    await render()
    await during(host.firstElementChild as HTMLElement, render)
  } finally {
    await act(async () => root.unmount())
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    await dom.happyDOM.close()
  }
}
chat.height = 2000

// #7155: closing the reply bar re-renders the chat. A reader who scrolled up just before was
// pulled back to the bottom, as the scroll event that lets go of it had not fired yet.
test('a render before the scroll event leaves a reader who scrolled up where they are', async () => {
  chat.height = 2000
  await chat(async (scroller, render) => {
    assert.equal(scroller.scrollTop, 2000, 'an opened chat shows its bottom')
    scroller.scrollTop = 1000
    await render()
    assert.equal(scroller.scrollTop, 1000)
  })
})

test('a render after the posts grew keeps a reader at the bottom there', async () => {
  chat.height = 2000
  await chat(async (scroller, render) => {
    chat.height = 2600
    await render()
    assert.equal(scroller.scrollTop, 2600)
  })
})
