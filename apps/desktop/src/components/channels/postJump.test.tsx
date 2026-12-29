import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, useRef } from 'react'

const dom = new Window()
const resized: (() => void)[] = []

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  CSS: { escape: (id: string) => id },
  requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
  ResizeObserver: class {
    constructor(callback: () => void) {
      resized.push(callback)
    }
    observe() {}
    disconnect() {}
  },
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })

const { openChannelAtPost, useOpenAtPost } = await import('./postJump.ts')
const { useStickToBottom } = await import('./useStickToBottom.ts')
const { createRoot } = await import('react-dom/client')

const BOTTOM = 9_000
const POST_TOP = 100
const posts = [{ id: 'old' }, { id: 'new' }]
const noReply = () => {}

/** The chat's scroller, 10,000px of posts in a 1,000px view. */
function measure(scroller: HTMLDivElement | null) {
  if (!scroller) return
  Object.defineProperty(scroller, 'scrollHeight', { value: BOTTOM + 1_000 })
  Object.defineProperty(scroller, 'clientHeight', { value: 1_000 })
}

function Chat() {
  const ref = useRef<HTMLDivElement | null>(null)

  useStickToBottom(ref, null)
  useOpenAtPost('chat', posts, noReply)

  return (
    <div
      data-chat
      ref={(node) => {
        measure(node)
        ref.current = node
      }}
    >
      <div>
        {posts.map(({ id }) => (
          <div
            key={id}
            data-post-id={id}
            ref={(node) => {
              // As a browser does: a smooth scroll has moved nothing yet when this returns.
              if (node)
                node.scrollIntoView = (options) => {
                  if (typeof options === 'object' && options.behavior === 'smooth') return
                  ref.current!.scrollTop = POST_TOP
                }
            }}
          />
        ))}
      </div>
    </div>
  )
}

test('a chat opened at a post stays there while its posts take their size', async () => {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)

  openChannelAtPost('chat', 'old')
  await act(async () => root.render(<Chat />))
  const scroller = host.querySelector<HTMLElement>('[data-chat]')!

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  for (const report of resized) report()
  assert.equal(scroller.scrollTop, POST_TOP)
  await act(async () => root.unmount())
})
