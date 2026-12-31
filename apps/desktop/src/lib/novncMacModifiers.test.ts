// A Mac viewer taking over a screen over noVNC, with patches/@novnc__novnc@1.7.0.patch.
// Upstream sends Command as Alt, which a Mac screen reads as Option (Command+Z typed "Ω"),
// and releases Shift at once while Command is held, so Command+Shift+Z undid again.
// Left Option must stay Alt, but only once a key needs it: with Alt down, an app types
// nothing for a character Option composed (π). Right Option stays AltGr.
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('a Mac viewer sends Command as Super and left Option as Alt, except to compose', async () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { platform: 'MacIntel' },
    configurable: true,
  })
  Object.assign(globalThis, {
    window: { console, addEventListener: () => {} },
    document: { documentElement: {} },
    MutationObserver: Object,
  })
  // @ts-expect-error noVNC ships no types for its internals
  const { default: Keyboard } =
    await import('../../node_modules/@novnc/novnc/core/input/keyboard.js')
  // @ts-expect-error noVNC ships no types for its internals
  const { default: RFB } = await import('../../node_modules/@novnc/novnc/core/rfb.js')
  const keyboard = new Keyboard(null)
  const sent: string[] = []

  keyboard.onkeyevent = (keysym: number, _code: string, down: boolean) => {
    sent.push(`${down ? 'down' : 'up'} 0x${keysym.toString(16)}`)
  }
  const event = (key: string, code: string, location: number, metaKey: boolean) => ({
    key,
    code,
    location,
    metaKey,
    getModifierState: () => false,
    preventDefault: () => {},
    stopPropagation: () => {},
  })
  const press = (key: string, code: string, location = 0, metaKey = true) =>
    keyboard._handleKeyDown(event(key, code, location, metaKey))
  const release = (key: string, code: string, location = 0) =>
    keyboard._handleKeyUp(event(key, code, location, false))

  press('Meta', 'MetaLeft', 1)
  press('Shift', 'ShiftLeft', 1)
  press('z', 'KeyZ')
  press('Alt', 'AltLeft', 1)
  press('Meta', 'MetaRight', 2)
  press('Alt', 'AltRight', 2)
  assert.deepEqual(sent, [
    'down 0xffeb',
    'down 0xffe1',
    'down 0x7a',
    'up 0x7a',
    'down 0xffe9',
    'down 0xffec',
    'down 0xfe03',
  ])

  // Option composes a character: no Alt at all. Option then a key: Alt. A tap: Alt.
  const option = (key?: string, code = '') => {
    keyboard._allKeysUp()
    sent.length = 0
    press('Alt', 'AltLeft', 1, false)
    if (key) {
      press(key, code, 0, false)
      release(key, code)
    }
    release('Alt', 'AltLeft', 1)

    return sent
  }

  assert.deepEqual(option('π', 'KeyP'), ['down 0x7f0', 'up 0x7f0'])
  assert.deepEqual(option('Tab', 'Tab'), ['down 0xffe9', 'down 0xff09', 'up 0xff09', 'up 0xffe9'])
  assert.deepEqual(option(), ['down 0xffe9', 'up 0xffe9'])

  // Option pressed over the picture is Alt for a drag or its drop, not for a hover.
  const screen = {
    _keyboard: keyboard,
    _canvas: { getBoundingClientRect: () => ({ left: 0, right: 9, top: 0, bottom: 9 }) },
    _handleMouseMove: () => sent.push('mouse'),
    _handleMouseButton: () => sent.push('mouse'),
  }
  const mouse = (type: string, buttons: number) => {
    keyboard._allKeysUp()
    press('Alt', 'AltLeft', 1, false)
    sent.length = 0
    RFB.prototype._handleMouse.call(screen, {
      type,
      buttons,
      altKey: true,
      clientX: 1,
      clientY: 1,
      preventDefault: () => {},
      stopPropagation: () => {},
    })

    return sent
  }

  assert.deepEqual(mouse('mousemove', 0), ['mouse'])
  assert.deepEqual(mouse('mousemove', 1), ['down 0xffe9', 'mouse'])
  assert.deepEqual(mouse('mouseup', 0), ['down 0xffe9', 'mouse'])
})
