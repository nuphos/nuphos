import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isOwnScreen } from './ownScreen.ts'

test('only display 0 of this machine is the screen this window is on', () => {
  const machine = ['mac-1']

  assert.equal(isOwnScreen(machine, { deviceId: 'mac-1', display: 0 }), true)
  assert.equal(isOwnScreen(machine, { deviceId: 'mac-1', display: 3 }), false)
  assert.equal(isOwnScreen(machine, { deviceId: 'mac-2', display: 0 }), false)
  assert.equal(isOwnScreen(machine, { display: 0 }), false)
  assert.equal(isOwnScreen(undefined, { deviceId: 'mac-1', display: 0 }), false)
})

test('the CLI on this machine hands over the same screen as this app', () => {
  const machine = ['mac-1-app', 'mac-1-cli']

  assert.equal(isOwnScreen(machine, { deviceId: 'mac-1-cli', display: 0 }), true)
  assert.equal(isOwnScreen(machine, { deviceId: 'mac-2-cli', display: 0 }), false)
})
