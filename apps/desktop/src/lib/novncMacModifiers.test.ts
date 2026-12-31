// A Mac viewer taking over a screen over noVNC, with patches/@novnc__novnc@1.7.0.patch.
// Upstream sends Command as Alt, which a Mac screen reads as Option (Command+Z typed "Ω"),
// and releases Shift at once while Command is held, so Command+Shift+Z undid again.
// Left Option must stay Alt; right Option stays AltGr, for typing special characters.
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('a Mac viewer sends Command as Super, left Option as Alt, and keeps them held', async () => {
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
  const keyboard = new Keyboard(null)
  const sent: string[] = []

  keyboard.onkeyevent = (keysym: number, _code: string, down: boolean) => {
    sent.push(`${down ? 'down' : 'up'} 0x${keysym.toString(16)}`)
  }
  const press = (key: string, code: string, location: number, metaKey = true) =>
    keyboard._handleKeyDown({
      key,
      code,
      location,
      metaKey,
      getModifierState: () => false,
      preventDefault: () => {},
      stopPropagation: () => {},
    })

  press('Meta', 'MetaLeft', 1)
  press('Shift', 'ShiftLeft', 1)
  press('z', 'KeyZ', 0)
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
})
