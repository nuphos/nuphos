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

const { createRoot } = await import('react-dom/client')
const { BindWhatsAppDialog } = await import('./BindWhatsAppDialog')

type Status = import('../api/window-team').WhatsAppStatus

async function open(status: Status, rejectConnect = false, failLoad = false) {
  dom.document.body.innerHTML = ''
  const calls = { connect: [] as string[], disconnect: 0 }
  let current = status

  Object.assign(globalThis.window, {
    api: {
      atlasGetWhatsAppStatus: async () => {
        if (failLoad) throw new Error('offline')

        return current
      },
      atlasConnectWhatsApp: async (_team: string, key: string) => {
        calls.connect.push(key)
        if (rejectConnect) throw new Error('invalid_whatsapp_key')
        current = { connected: true, invalid: false }
      },
      atlasDisconnectWhatsApp: async () => {
        calls.disconnect++
        current = { connected: false, invalid: false }
      },
    },
  })
  await act(async () => {
    createRoot(dom.document.createElement('div') as unknown as HTMLElement).render(
      createElement(BindWhatsAppDialog, {
        teamId: 'team',
        onClose: () => undefined,
      }),
    )
  })

  return calls
}

const statusText = () => dom.document.querySelector('[data-testid=whatsapp-status]')?.textContent
const button = (name: string) =>
  [...dom.document.querySelectorAll('button')].find((b) => b.textContent === name)

test('pasting a key connects, then the screen offers Reconnect and Disconnect', async () => {
  const calls = await open({ connected: false, invalid: false })

  assert.match(statusText() ?? '', /Not connected/)
  assert.equal(button('Disconnect'), undefined)
  const input = dom.document.querySelector('input') as unknown as HTMLInputElement
  const set = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

  await act(async () => {
    set?.call(input, '  wa_demo_key  ')
    input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
  })
  await act(async () => {
    button('Connect')?.click()
  })
  assert.deepEqual(calls.connect, ['wa_demo_key'])
  assert.match(statusText() ?? '', /Connected/)
  assert.ok(button('Reconnect'))
  assert.equal(input.value, '')
})

test('Disconnect removes the connection', async () => {
  const calls = await open({ connected: true, invalid: false })

  await act(async () => {
    button('Disconnect')?.click()
  })
  assert.equal(calls.disconnect, 1)
  assert.match(statusText() ?? '', /Not connected/)
  assert.equal(button('Disconnect'), undefined)
})

test('a rejected key says so', async () => {
  await open({ connected: false, invalid: true })
  assert.match(statusText() ?? '', /rejected/)
})

async function type(value: string) {
  const input = dom.document.querySelector('input') as unknown as HTMLInputElement
  const set = Object.getOwnPropertyDescriptor(dom.HTMLInputElement.prototype, 'value')?.set

  await act(async () => {
    set?.call(input, value)
    input.dispatchEvent(new dom.Event('input', { bubbles: true }) as unknown as Event)
  })
}

test('a rejected key leaves the status unchanged and re-enables Connect', async () => {
  const calls = await open({ connected: false, invalid: false }, true)

  await type('wa_bad_key')
  await act(async () => {
    button('Connect')?.click()
  })
  assert.deepEqual(calls.connect, ['wa_bad_key'])
  assert.match(statusText() ?? '', /Not connected/)
  assert.equal((button('Connect') as unknown as HTMLButtonElement).disabled, false)
})

test('an empty or whitespace key is not sent', async () => {
  const calls = await open({ connected: false, invalid: false })

  await act(async () => {
    button('Connect')?.click()
  })
  await type('   ')
  await act(async () => {
    button('Connect')?.click()
  })
  assert.deepEqual(calls.connect, [])
})

test('a failed status load says Unknown, not Not connected', async () => {
  await open({ connected: false, invalid: false }, false, true)
  assert.match(statusText() ?? '', /Unknown/)
})

test('after a failed load, a successful connect shows Connected', async () => {
  await open({ connected: false, invalid: false }, false, true)
  await type('wa_good_key')
  await act(async () => {
    button('Connect')?.click()
  })
  assert.match(statusText() ?? '', /Connected/)
})
