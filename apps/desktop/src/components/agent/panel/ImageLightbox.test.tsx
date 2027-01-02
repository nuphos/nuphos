import assert from 'node:assert/strict'

import { afterEach, test } from 'bun:test'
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

const { ImageLightbox } = await import('./ImageLightbox')
const { createRoot } = await import('react-dom/client')

const images = [
  { url: 'https://example.test/a.png', fileName: 'a.png' },
  { url: 'https://example.test/b.png', fileName: 'b.png' },
]
let unmount: (() => Promise<void>) | undefined

afterEach(() => unmount?.())

const settle = (ms = 0) => new Promise((done) => setTimeout(done, ms))

type ZoomStep = 'in' | 'out' | 'reset'
/** What the viewer told the main process about ⌘/Ctrl + = − 0: true for a claim, false to let go. */
const zoomKeyClaims: boolean[] = []
/** A press of those keys, as the main process sends it to the page that claimed them. */
let pressZoomKey: ((step: ZoomStep) => void) | undefined

Object.assign(dom, {
  api: {
    claimPageZoomKeys: (onKey: (step: ZoomStep) => void) => {
      zoomKeyClaims.push(true)
      pressZoomKey = onKey

      return () => {
        zoomKeyClaims.push(false)
        pressZoomKey = undefined
      }
    },
  },
})

// The viewer opens in a portal, so its controls are looked up in the whole document.
async function open(
  props: {
    images?: typeof images
    index?: number
    onDownload?: (index: number) => void
    onCopy?: () => void
  } = {},
) {
  const calls = { index: [] as (number | null)[], link: 0 }
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const lightbox = createElement(ImageLightbox, {
    images,
    index: 1,
    onIndexChange: (index) => calls.index.push(index),
    ...props,
  })

  await act(async () => {
    root.render(createElement('a', { href: '#', onClick: () => calls.link++ }, lightbox))
    await settle()
  })
  unmount = () => act(() => root.unmount())
  const show = (index: number | null) =>
    act(async () => {
      root.render(
        createElement(
          'a',
          { href: '#', onClick: () => calls.link++ },
          createElement(ImageLightbox, {
            images,
            index,
            onIndexChange: (i) => calls.index.push(i),
            ...props,
          }),
        ),
      )
      await settle()
    })
  const button = (label: string) =>
    dom.document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null
  const popup = dom.document.querySelector('[role="dialog"]') as HTMLElement | null

  assert.ok(popup, 'the viewer is open')
  const dispatch = (event: Event) => act(async () => void popup.dispatchEvent(event))
  const key = (init: KeyboardEventInit) =>
    dispatch(new dom.KeyboardEvent('keydown', { ...init, bubbles: true }) as never)

  return { calls, button, popup, dispatch, key, show }
}

test('every control sits in one bar under the image, in reading order', async () => {
  const used: unknown[] = []
  const { button } = await open({ onDownload: (i) => used.push(i), onCopy: () => used.push(0) })
  const bar = dom.document.querySelector('[role="group"][aria-label="Viewer controls"]')

  assert.ok(bar, 'one bar holds the controls')
  const order = [...bar.querySelectorAll('button')].map((b) => b.title)

  assert.deepEqual(order, [
    'Previous image',
    'Next image',
    'File options',
    'Zoom out (−)',
    'Zoom in (+)',
    'Zoom level',
    'Copy image',
    'Download',
    'Details',
    'Close preview',
  ])
  assert.ok(bar.textContent?.includes('b.png'), 'the file name')
  assert.ok(bar.textContent?.includes('2/2'), 'the position in the group')
  assert.equal(button('Zoom out')?.disabled, true, 'nothing to zoom out of at fit size')
})

test('Download downloads the shown item, once, without reaching an enclosing link', async () => {
  const downloads: number[] = []
  const { calls, button } = await open({ onDownload: (index) => downloads.push(index) })
  const download = button('Download')

  assert.ok(download)
  assert.equal(download.title, 'Download')
  const labelled = [...dom.document.querySelectorAll('button')].filter(
    (b) => b.title === 'Download' || b.textContent?.includes('Download'),
  )

  assert.equal(labelled.length, 1, 'the viewer has one Download control')

  await act(async () => download.click())

  assert.deepEqual(downloads, [1])
  assert.deepEqual(calls, { index: [], link: 0 })
})

test('without onDownload the viewer has no Download button', async () => {
  const { button } = await open()

  assert.ok(button('Close preview'))
  assert.equal(button('Download'), null)
})

test('Esc, the Back shortcut, the mouse Back button and the close X all close it', async () => {
  const mac = navigator.userAgent.includes('Macintosh')
  const back = {
    key: mac ? '[' : 'ArrowLeft',
    code: mac ? 'BracketLeft' : 'ArrowLeft',
    metaKey: mac,
    altKey: !mac,
  }
  const { calls, button, dispatch } = await open()

  await dispatch(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as never)
  await dispatch(new dom.KeyboardEvent('keydown', { ...back, bubbles: true }) as never)
  await dispatch(new dom.MouseEvent('mouseup', { button: 3, bubbles: true }) as never)
  await act(async () => button('Close preview')?.click())

  assert.deepEqual(calls, { index: [null, null, null, null], link: 0 })
})

test('← → and the prev / next buttons step through the group and wrap; ↑ ↓ do not', async () => {
  const { calls, button, key } = await open()

  await key({ key: 'ArrowRight' })
  await key({ key: 'ArrowLeft' })
  await key({ key: 'ArrowUp' })
  await key({ key: 'ArrowDown' })
  await act(async () => button('Next image')?.click())

  assert.deepEqual(calls.index, [0, 0, 0])
})

test('a single image has no prev / next, and ← → do nothing', async () => {
  const { calls, button, key } = await open({ images: images.slice(0, 1), index: 0 })
  const bar = dom.document.querySelector('[role="group"][aria-label="Viewer controls"]')

  assert.equal(button('Previous image'), null)
  assert.equal(button('Next image'), null)
  assert.ok(button('Close preview'))
  assert.ok(!bar?.textContent?.includes('1/1'), 'no position for a single item')
  await key({ key: 'ArrowRight' })
  assert.deepEqual(calls.index, [])
})

test('the ⌘/Ctrl = − 0 presses the main process sends zoom the image while it is open', async () => {
  zoomKeyClaims.length = 0
  const { popup, button } = await open()
  const level = () => popup.querySelector('button[title="Zoom level"]')?.textContent?.trim()
  const press = (step: ZoomStep) => act(async () => pressZoomKey?.(step))

  assert.deepEqual(zoomKeyClaims, [true])
  assert.equal(level(), '100%')
  await press('in')
  assert.equal(level(), '150%')
  await press('in')
  assert.equal(level(), '225%')
  await press('out')
  assert.equal(level(), '150%')
  await press('reset')
  assert.equal(level(), '100%')
  await press('out')
  assert.equal(level(), '100%', 'zoom out stops at Fit')
  assert.equal(button('Zoom out')?.disabled, true)
  const close = unmount

  unmount = undefined
  await close?.()
  assert.deepEqual(zoomKeyClaims, [true, false])
  assert.equal(pressZoomKey, undefined, 'the viewer lets go of the keys when it closes')
})

test('outside the app, ⌘/Ctrl with = − 0 reach the viewer as keys and zoom the image', async () => {
  const { popup, key } = await open()
  const level = () => popup.querySelector('button[title="Zoom level"]')?.textContent?.trim()

  await key({ key: '=', metaKey: true })
  assert.equal(level(), '150%')
  await key({ key: '=', ctrlKey: true })
  assert.equal(level(), '225%')
  await key({ key: '-', metaKey: true })
  assert.equal(level(), '150%')
  await key({ key: '0', ctrlKey: true })
  assert.equal(level(), '100%')
})

// A scrollbar in Fit would shrink the size Fit is measured from, and the image would flicker (#9666).
test('the image scrolls only while zoomed in, never in Fit', async () => {
  const { popup, key } = await open()
  const overflow = () =>
    popup
      .querySelector('img')
      ?.closest('.overscroll-contain')
      ?.className.match(/overflow-\w+/)?.[0]

  assert.equal(overflow(), 'overflow-hidden')
  await key({ key: '+' })
  assert.equal(overflow(), 'overflow-auto')
  await key({ key: '0' })
  assert.equal(overflow(), 'overflow-hidden')
})

test('the bar stays faded and inert while the image grows in, then comes alive', async () => {
  const { popup } = await open()
  const bar = popup.querySelector('[role="group"][aria-label="Viewer controls"]')?.parentElement

  assert.ok(bar)
  // happy-dom never loads the image, so the bar waits for its fallback.
  assert.equal(bar.hasAttribute('inert'), true)
  assert.ok(bar.className.includes('opacity-0'))
  await act(() => settle(1100))
  assert.equal(bar.hasAttribute('inert'), false)
  assert.ok(!bar.className.includes('opacity-0'))
})

test('the side panel lists the group and picks another file', async () => {
  const { calls, button } = await open()
  const toggle = button('Details')

  assert.ok(toggle)
  assert.equal(toggle.getAttribute('aria-pressed'), 'false')
  assert.equal(dom.document.querySelector('aside[aria-label="Details"]'), null)

  await act(async () => toggle.click())

  const panel = dom.document.querySelector('aside[aria-label="Details"]')

  assert.ok(panel, 'the panel opens beside the image')
  assert.equal(toggle.getAttribute('aria-pressed'), 'true')
  const files = [...panel.querySelectorAll('li button')]

  assert.equal(files.length, 2)
  assert.equal(files[1]?.getAttribute('aria-current'), 'true')
  await act(async () => (files[0] as unknown as HTMLButtonElement).click())

  assert.deepEqual(calls.index, [0])
})

test('the % menu offers Zoom to fit and fixed zoom steps', async () => {
  const { popup } = await open()
  const trigger = popup.querySelector('button[title="Zoom level"]') as HTMLButtonElement | null

  assert.ok(trigger)
  await act(async () => {
    trigger.click()
    await settle()
  })
  const items = [...dom.document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')]
  const labels = items.map((item) => item.textContent?.trim())

  assert.ok(
    labels.some((label) => label?.startsWith('Zoom to fit')),
    labels.join(', '),
  )
  assert.ok(
    labels.some((label) => label?.startsWith('100%')),
    labels.join(', '),
  )
  assert.ok(
    labels.some((label) => label?.startsWith('800%')),
    labels.join(', '),
  )
})

test('right-clicking the image opens a menu that copies or downloads it', async () => {
  const used: string[] = []
  const { calls } = await open({
    onDownload: (i) => used.push(`download ${String(i)}`),
    onCopy: () => used.push('copy'),
  })
  const image = dom.document.querySelector('img') as unknown as HTMLElement
  const event = new dom.MouseEvent('contextmenu', { bubbles: true, cancelable: true })

  await act(async () => {
    image.dispatchEvent(event)
    await settle()
  })

  assert.equal(event.defaultPrevented, true)
  const items = [...dom.document.querySelectorAll('[role="menuitem"]')]

  assert.deepEqual(
    items.map((i) => i.textContent),
    ['Copy image', 'Download'],
  )
  await act(async () => (items[1] as HTMLElement).click())
  assert.deepEqual(used, ['download 1'])
  assert.deepEqual(calls.index, [], 'the viewer stays open')
})

test('a menu open when the viewer closes does not come back on the next visit', async () => {
  const { show } = await open({ onDownload: () => 0 })
  const image = () => dom.document.querySelector('img') as unknown as HTMLElement

  await act(async () => {
    image().dispatchEvent(new dom.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await settle()
  })
  assert.equal(dom.document.querySelectorAll('[role="menuitem"]').length, 1)
  await show(null)
  await show(1)
  assert.equal(dom.document.querySelectorAll('[role="menuitem"]').length, 0)
})

test('arrows at the image sides step through the group and wrap', async () => {
  const { calls } = await open({ index: 0 })
  const arrows = [...dom.document.querySelectorAll('button[aria-hidden="true"]')] as HTMLElement[]

  assert.equal(arrows.length, 2)
  await act(async () => arrows[0]?.click())
  await act(async () => arrows[1]?.click())

  assert.deepEqual(calls.index, [1, 1])
})

test('a single image has no side arrows', async () => {
  await open({ images: images.slice(0, 1), index: 0 })
  assert.equal(dom.document.querySelectorAll('button[aria-hidden="true"]').length, 0)
})

test('focus rests on the dialog, so no focus ring can frame the whole image area', async () => {
  const { popup } = await open()

  await act(() => settle(20))
  assert.ok(dom.document.activeElement === popup, 'focus rests on the dialog')
  // Any focusable box that is not a control would take the app's inset ring at the viewer's size.
  assert.equal(popup.querySelectorAll('[tabindex]:not([tabindex="-1"], button, span)').length, 0)
})

test('a video keeps the initial focus, so Space pauses it', async () => {
  const video = { url: 'https://example.test/c.mp4', fileName: 'c.mp4', video: true }
  const { popup } = await open({ images: [video], index: 0 })

  await act(() => settle(20))
  assert.ok(dom.document.activeElement === popup.querySelector('video'), 'focus is on the video')
})
