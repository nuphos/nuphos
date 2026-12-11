import assert from 'node:assert/strict'

import { afterAll, mock, test } from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement, Fragment, useState } from 'react'

import { LAYERS, layerUtility } from '../lib/layers'

import type { Layer } from '../lib/layers'

// #5817: deleting a team asks for a two-factor code from inside the confirm
// dialog. The prompt opened under the dialog's backdrop, out of reach, and the
// delete waited on it forever with the whole app blocked.

const reauthed: string[] = []

mock.module('../api', () => ({
  api: {
    atlasReauthMfa: (code: string) => {
      reauthed.push(code)

      return Promise.resolve()
    },
    atlasReauthWithPasskey: () => Promise.resolve(),
  },
}))
mock.module('./ui/toast', () => ({ toast: { apiError: () => null, error: () => null } }))
mock.module('../lib/frontendErrorReporter', () => ({ reportFrontendError: () => null }))

// Base UI picks its layout-effect hook when it loads, by whether there is a
// document: install the DOM before importing it.
const dom = new Window()
const domGlobals = {
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  Element: dom.Element,
  Node: dom.Node,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
}
const originals = Object.keys(domGlobals).map(
  (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
)

for (const [key, value] of Object.entries(domGlobals))
  Object.defineProperty(globalThis, key, { configurable: true, value })

const { AppAlertDialog } = await import('./ui/alert-dialog')
const { StepUpPrompt } = await import('./MfaCodeDialog')
const { withStepUp } = await import('../lib/stepUp')

const REAUTH_REQUIRED = new Error(
  `__ATLAS_API_ERROR__${JSON.stringify({
    code: 'reauth_required',
    message: 'Confirm it’s you',
    details: { method: 'mfa' },
  })}`,
)

const UTILITY_LAYER = new Map(
  (Object.keys(LAYERS) as Layer[]).map((layer) => [`z-${layerUtility(layer)}`, LAYERS[layer]]),
)

/**
 * The z-index an element paints at among the body's overlays: the first layer
 * utility on it or an ancestor. Base UI's `[data-base-ui-inert]` backdrop gets
 * the modal layer from index.css. Anything else is page content, at 0.
 */
function layerOf(element: Element): number {
  for (let el: Element | null = element; el; el = el.parentElement) {
    for (const name of Array.from(el.classList)) {
      const z = UTILITY_LAYER.get(name)

      if (z !== undefined) return z
    }
    if (el.hasAttribute('data-base-ui-inert')) return LAYERS.modal
  }

  return 0
}

/** Whether `a` paints over `b`: a higher layer, or the same layer and later in the document. */
function paintsOver(a: Element, b: Element): boolean {
  const za = layerOf(a)
  const zb = layerOf(b)

  if (za !== zb) return za > zb

  return Boolean(b.compareDocumentPosition(a) & 4 /* DOCUMENT_POSITION_FOLLOWING */)
}

async function mount() {
  const { createRoot } = await import('react-dom/client')
  const container = dom.document.createElement('div')

  dom.document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)

  let attempts = 0
  let closed = 0
  // An API method that needs a fresh code the first time, as deleting a team does.
  const team = withStepUp({
    delete: () => (attempts++ === 0 ? Promise.reject(REAUTH_REQUIRED) : Promise.resolve()),
  })

  function DeleteTeam() {
    const [open, setOpen] = useState(true)

    return createElement(
      Fragment,
      null,
      createElement(AppAlertDialog, {
        open,
        title: 'Delete team',
        description: 'This cannot be undone.',
        confirmLabel: 'Delete',
        destructive: true,
        onConfirm: () => team.delete(),
        onClose: () => {
          closed++
          setOpen(false)
        },
      }),
      createElement(StepUpPrompt),
    )
  }

  await act(async () => root.render(createElement(DeleteTeam)))
  const body = dom.document.body as unknown as HTMLElement

  return {
    body,
    attempts: () => attempts,
    closed: () => closed,
    settle: () => act(async () => new Promise((resolve) => setTimeout(resolve, 200))),
    unmount: async () => {
      await act(() => root.unmount())
      container.remove()
    },
  }
}

afterAll(async () => {
  await dom.happyDOM.close()
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})

test('a step-up asked for by a confirm dialog opens above it, and the action settles', async () => {
  reauthed.length = 0
  const ui = await mount()

  try {
    await ui.settle()
    const confirm = ui.body.querySelector('[role="alertdialog"]')

    assert.ok(confirm, 'the confirm dialog is open')
    const deleteButton = Array.from(confirm.querySelectorAll('button')).find(
      (button) => button.textContent === 'Delete',
    )

    assert.ok(deleteButton)
    await act(async () => deleteButton.click())
    await ui.settle()

    const prompt = ui.body.querySelector('[role="dialog"][aria-modal="true"]')

    assert.ok(prompt, 'the step-up prompt opened')
    assert.match(prompt.textContent ?? '', /Confirm it’s you/)

    // Above everything the confirm dialog put on screen: its own backdrop,
    // its panel, and Base UI's invisible outside-press backdrop.
    const confirmLayers = [
      confirm,
      ...Array.from(ui.body.querySelectorAll('[data-base-ui-inert]')),
      ...Array.from(ui.body.querySelectorAll('[role="presentation"]')),
    ].filter((el) => !prompt.contains(el) && !el.contains(prompt))

    assert.ok(confirmLayers.length > 1, 'found the confirm dialog layers')
    for (const layer of confirmLayers)
      assert.ok(
        paintsOver(prompt, layer),
        `the prompt (z ${layerOf(prompt)}) paints over ${layer.outerHTML.slice(0, 80)} (z ${layerOf(layer)})`,
      )
    // On its own layer, not just later in the document: it must stay above
    // a dialog that opens while it is up.
    assert.equal(layerOf(prompt), LAYERS.stepUp)
    assert.ok(LAYERS.stepUp > Math.max(LAYERS.modal, LAYERS.floating, LAYERS.lightbox))

    // Reachable: not hidden from input or assistive tech by the confirm dialog.
    const input = prompt.querySelector('input')

    assert.ok(input, 'the code field is there')
    assert.equal(input.closest('[inert], [aria-hidden="true"]'), null)

    // A full code submits by itself; the delete then runs again and the dialog closes.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
        ?.set as (v: string) => void

      setter.call(input, '123456')
      input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
    })
    await ui.settle()

    assert.deepEqual(reauthed, ['123456'])
    assert.equal(ui.attempts(), 2, 'the delete ran again after the code')
    assert.equal(ui.closed(), 1, 'the confirm dialog closed once the delete settled')
    assert.equal(ui.body.querySelector('[role="dialog"][aria-modal="true"]'), null)
  } finally {
    await ui.unmount()
  }
})
