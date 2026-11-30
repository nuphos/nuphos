import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isOwnScreen } from './ownScreen.ts'

test('only display 0 of this machine is the screen this window is on', () => {
  const here = { userId: 'me', deviceId: 'mac-1' }

  assert.equal(isOwnScreen(here, { deviceId: 'mac-1', display: 0 }), true)
  assert.equal(isOwnScreen(here, { deviceId: 'mac-1', display: 3 }), false)
  assert.equal(isOwnScreen(here, { deviceId: 'mac-2', display: 0 }), false)
  assert.equal(isOwnScreen(here, { display: 0 }), false)
  assert.equal(isOwnScreen(null, { deviceId: 'mac-1', display: 0 }), false)
})
