import assert from 'node:assert/strict'

import { mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'

import type { CSSProperties } from 'react'

mock.module('./BotAvatarImage', () => ({
  BotAvatarImage: ({
    file,
    style,
    onPointerEnter,
  }: {
    file: string
    style: CSSProperties
    onPointerEnter?: (event: { pointerType: string }) => void
  }) => createElement('img', { src: file, style, onPointerEnter }),
}))
const { AgentAvatar } = await import('./AgentAvatar')

const dom = new Window()

for (const [key, value] of Object.entries({
  window: dom,
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  Node: dom.Node,
  IS_REACT_ACT_ENVIRONMENT: true,
}))
  Object.defineProperty(globalThis, key, { configurable: true, value })

async function render(props: Partial<Parameters<typeof AgentAvatar>[0]>) {
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as HTMLElement)

  await act(() =>
    root.render(createElement(AgentAvatar, { agentId: 'bot-1', avatar: '07-ada', ...props })),
  )
  const html = container.innerHTML

  await act(() => root.unmount())

  return html
}

test("a Bot's character sits on a full-size disc in its tint, under the runtime badge", async () => {
  const html = await render({ avatarBackground: 'sky', size: 16 })
  const disc = html.indexOf('data-avatar-background="sky"')

  assert.ok(disc > 0, html)
  // A theme token, never a color written into the component.
  assert.match(html, /background: rgb\(var\(--color-avatar-sky\)\)/)
  assert.match(html.slice(disc), /^[^>]*width: 16px; height: 16px/)
  // Drawn first: the character and the badge paint over it.
  assert.ok(disc < html.indexOf('<img'), html)
})

test('unset, None or a tint this build does not know sits on a white disc, never transparent', async () => {
  for (const avatarBackground of [undefined, 'none', 'teal'])
    assert.match(
      await render({ avatarBackground }),
      /data-avatar-background[^>]*background: rgb\(var\(--color-avatar-white\)\)/,
      String(avatarBackground),
    )
})

test('an uploaded photo is not given a background', async () => {
  assert.doesNotMatch(
    await render({
      avatar: 'https://lh3.googleusercontent.com/a/photo',
      avatarBackground: 'sky',
    }),
    /data-avatar-background/,
  )
})

/** The runtime badge's width on a face of this size. */
async function badge(size: number) {
  const html = await render({ provider: 'claude', size })

  return /data-runtime-badge[^>]*style="width: (\d+)px; height: \1px/.exec(html)?.[1]
}

test('the runtime badge keeps to about a third of a large face, and stays legible on small faces', async () => {
  assert.equal(await badge(24), '11')
  assert.equal(await badge(28), '14')
  assert.equal(await badge(36), '14')
  assert.equal(await badge(56), '21')
  assert.equal(await badge(72), '26')
})

test('the runtime badge sits on the circle edge for characters and photos', async () => {
  for (const avatar of ['07-ada', 'https://lh3.googleusercontent.com/a/photo']) {
    const html = await render({ avatar, provider: 'claude', size: 28 })
    const position = /data-runtime-badge[^>]*right: (-?[\d.]+)px; bottom: \1px/.exec(html)

    assert.ok(position, html)
    assert.ok(Math.abs(Number(position[1]) - (7 - 28 / Math.sqrt(8))) < 0.001)
  }
})

test('a cluster face (no badge) keeps the disc within its slot and insets the artwork', async () => {
  const html = await render({ showBadge: false, provider: 'claude', size: 18 })

  assert.match(html, /data-avatar-background[^>]*width: 18px; height: 18px/)
  assert.match(html, /<img[^>]*scale: 0\.84/)
  assert.doesNotMatch(html, /data-runtime-badge/)
})

const GROVE = `<svg viewBox="0 0 256 256"><clipPath id="groveDisc"/><g clip-path="url(#groveDisc)">${'<g class="shine" opacity="0"/>'.repeat(3)}</g></svg>`

test('each Winter grove face inlines its scene with its own clip, and pointing lights it once a round', async () => {
  const blinks: { delay: number; cancelled: boolean }[] = []

  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: () => Promise.resolve(new Response(GROVE)),
  })
  Object.defineProperty(dom.Element.prototype, 'animate', {
    configurable: true,
    value: (_frames: unknown, { delay }: { delay: number }) => {
      const blink = { delay, cancelled: false }

      blinks.push(blink)

      return {
        cancel: () => {
          blink.cancelled = true
        },
      }
    },
  })
  const container = dom.document.createElement('div')
  const root = createRoot(container as unknown as HTMLElement)
  const faces = (background: string) =>
    act(() =>
      root.render([
        createElement(AgentAvatar, {
          key: 1,
          agentId: 'a',
          avatar: '14-napoleon',
          avatarBackground: background,
        }),
        createElement(AgentAvatar, {
          key: 2,
          agentId: 'b',
          avatar: '07-ada',
          avatarBackground: 'winter-grove',
        }),
      ]),
    )

  await faces('winter-grove')
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  const ids = [...container.querySelectorAll('clipPath')].map((clip) => clip.id)

  assert.equal(ids.length, 2)
  assert.notEqual(ids[0], ids[1])
  for (const id of ids) assert.ok(container.innerHTML.includes(`url(#${id})`), id)
  // Still under the scene: the illustration as a plain background.
  assert.match(
    container.innerHTML,
    /background: url\([^)]*\/bot-avatar-backgrounds\/winter-grove\.svg/,
  )

  const point = (pointerType: string) =>
    act(() => {
      container
        .querySelector('img')
        ?.dispatchEvent(new dom.PointerEvent('pointerover', { bubbles: true, pointerType }))
    })

  await point('touch')
  assert.equal(blinks.length, 0)
  await point('mouse')
  assert.deepEqual(
    blinks.map(({ delay }) => delay),
    [0, 500, 800],
  )
  // Within the round, pointing again neither restarts nor queues it.
  await point('mouse')
  assert.equal(blinks.length, 3)
  // A plain background puts the lights out.
  await faces('sky')
  assert.ok(blinks.every(({ cancelled }) => cancelled))
  assert.equal(container.querySelectorAll('clipPath').length, 1)
  await act(() => root.unmount())
})
