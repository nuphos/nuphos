import assert from 'node:assert/strict'

import { test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, useRef } from 'react'

import { useDismissOutside } from './summaryPlacement'

// Longer than the popover's grace delay.
const GRACE_PASSED_MS = 450

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A popover the mouse has been on, in a page: `over` moves the mouse onto an element. */
async function withPopover(
  run: (page: {
    closed: () => number
    over: (target: Element) => void
    outside: Element
    panel: Element
    page: Document
  }) => Promise<void>,
) {
  const dom = new Window()
  const values = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(values).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )

  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  const outside = dom.document.createElement('p')
  let closes = 0
  const Popover = () => {
    const ref = useRef<HTMLElement>(null)

    useDismissOutside(ref, () => closes++, true, true)

    return createElement('aside', { ref })
  }

  dom.document.body.append(outside, host)
  const root = createRoot(host as unknown as HTMLElement)

  try {
    await act(() => root.render(createElement(Popover)))
    await run({
      closed: () => closes,
      over: (target) =>
        target.dispatchEvent(new dom.PointerEvent('pointerover', { bubbles: true })),
      outside,
      panel: host.querySelector('aside') as Element,
      page: dom.document as unknown as Document,
    })
  } finally {
    act(() => root.unmount())
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
}

test('a popover the mouse has been on closes once the mouse leaves it', async () => {
  await withPopover(async ({ closed, over, outside, panel }) => {
    over(panel)
    over(outside)
    await sleep(GRACE_PASSED_MS)
    assert.equal(closed(), 1)
  })
})

// Picking something in a dialog the popover opened left the mouse on the page when the dialog
// closed, and the popover closed under it (Edit Bot's Runtime field, #6637).
test('a popover stays open after a dialog it opened closes, until the mouse is back on it', async () => {
  await withPopover(async ({ closed, over, outside, panel, page }) => {
    const dialog = page.createElement('div')

    dialog.setAttribute('role', 'dialog')
    Object.defineProperty(dialog, 'offsetHeight', { value: 100 })
    over(panel)
    page.body.append(dialog)
    over(dialog)
    dialog.remove()
    over(outside)
    await sleep(GRACE_PASSED_MS)
    assert.equal(closed(), 0)

    // Back on the popover, it closes on leaving again.
    over(panel)
    over(outside)
    await sleep(GRACE_PASSED_MS)
    assert.equal(closed(), 1)
  })
})

test('a dialog that opens while the popover waits to close keeps it open', async () => {
  await withPopover(async ({ closed, over, outside, panel, page }) => {
    const dialog = page.createElement('div')

    dialog.setAttribute('role', 'dialog')
    Object.defineProperty(dialog, 'offsetHeight', { value: 100 })
    over(panel)
    over(outside)
    page.body.append(dialog)
    await sleep(GRACE_PASSED_MS)
    dialog.remove()
    over(outside)
    await sleep(GRACE_PASSED_MS)
    assert.equal(closed(), 0)
  })
})
