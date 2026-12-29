import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, useEffect, useRef } from 'react'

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

const { dropPostJump, openChannelAtPost, useCaughtUp, useOpenAtPost } =
  await import('./postJump.ts')
const { useStickToBottom } = await import('./useStickToBottom.ts')
const { createRoot } = await import('react-dom/client')

const BOTTOM = 9_000
const POST_TOP = 100
const posts = [{ id: 'old' }, { id: 'new' }]
const noReply = () => {}
/** Written as the chat renders: whether it counts as read to its newest post. */
const read = { caughtUp: false }

/** The chat's scroller, 10,000px of posts in a 1,000px view. */
function measure(scroller: HTMLDivElement | null) {
  if (!scroller) return
  Object.defineProperty(scroller, 'scrollHeight', { value: BOTTOM + 1_000 })
  Object.defineProperty(scroller, 'clientHeight', { value: 1_000 })
}

function Chat() {
  const ref = useRef<HTMLDivElement | null>(null)

  useStickToBottom(ref, null, [])
  useOpenAtPost('chat', posts, noReply)
  const caughtUp = useCaughtUp('chat', ref)

  useEffect(() => {
    read.caughtUp = caughtUp
  }, [caughtUp])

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
                  ref.current!.scrollTop = id === 'new' ? BOTTOM : POST_TOP
                }
            }}
          />
        ))}
      </div>
    </div>
  )
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

async function open() {
  const host = document.createElement('div')

  document.body.append(host)
  const root = createRoot(host)

  await act(async () => root.render(<Chat />))
  await settle()

  return {
    scroller: host.querySelector<HTMLElement>('[data-chat]')!,
    close: () => act(async () => root.unmount()),
  }
}

/** As a reader scrolls: the position, then the event the next frame fires. */
const scrollTo = (scroller: HTMLElement, top: number) =>
  act(async () => {
    scroller.scrollTop = top
    scroller.dispatchEvent(new dom.Event('scroll') as unknown as Event)
  })

test('a chat opened at a post stays there while its posts take their size', async () => {
  openChannelAtPost('chat', 'old')
  const { scroller, close } = await open()

  for (const report of resized) report()
  assert.equal(scroller.scrollTop, POST_TOP)
  await close()
})

// #8810 review: opening a mention marked everything below it read.
test('a chat opened at an older post is caught up only at its bottom', async () => {
  openChannelAtPost('chat', 'old')
  const { scroller, close } = await open()

  assert.equal(read.caughtUp, false, 'the newer posts have not been on screen')
  await scrollTo(scroller, 5_000)
  assert.equal(read.caughtUp, false, 'nor halfway down')
  await scrollTo(scroller, BOTTOM)
  assert.equal(read.caughtUp, true)
  await scrollTo(scroller, POST_TOP)
  assert.equal(read.caughtUp, true, 'reading back afterwards takes nothing away')
  await close()
})

test('a chat opened without a link is caught up at once', async () => {
  const { scroller, close } = await open()

  assert.equal(read.caughtUp, true)
  await scrollTo(scroller, POST_TOP)
  assert.equal(read.caughtUp, true, 'wherever its reader goes')
  await close()
})

test('a chat opened at a post that shows with the newest is caught up', async () => {
  openChannelAtPost('chat', 'new')
  const { close } = await open()

  assert.equal(read.caughtUp, true)
  await close()
})

test('a chat whose post is nowhere to be read is caught up', async () => {
  openChannelAtPost('chat', 'gone')
  const { close } = await open()

  assert.equal(read.caughtUp, false, 'while it is looked for')
  await act(async () => dropPostJump('chat'))
  assert.equal(read.caughtUp, true)
  await close()
})

test('a chat left at an older post opens as usual the next time', async () => {
  openChannelAtPost('chat', 'old')
  const first = await open()

  assert.equal(read.caughtUp, false)
  await first.close()
  const next = await open()

  assert.equal(next.scroller.scrollTop, BOTTOM + 1_000, 'at its bottom')
  assert.equal(read.caughtUp, true)
  await next.close()
})
