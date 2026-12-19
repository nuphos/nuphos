import assert from 'node:assert/strict'
import test from 'node:test'

import { keysym, remotePoint, rfbButtons } from './desktopRtcInput.ts'

test('a point maps through the letterboxed picture, and the bars map to nothing', () => {
  const box = { width: 200, height: 200 }
  const video = { width: 100, height: 50 }

  // The picture is 200x100 in the middle: bars of 50 above and below.
  assert.deepEqual(remotePoint({ x: 100, y: 100 }, box, video), { x: 50, y: 25 })
  assert.deepEqual(remotePoint({ x: 0, y: 50 }, box, video), { x: 0, y: 0 })
  assert.equal(remotePoint({ x: 100, y: 20 }, box, video), undefined)
  assert.equal(remotePoint({ x: 100, y: 100 }, box, { width: 0, height: 0 }), undefined)
})

test('buttons are renumbered for RFB', () => {
  assert.equal(rfbButtons(1), 1)
  assert.equal(rfbButtons(2), 4)
  assert.equal(rfbButtons(4), 2)
  assert.equal(rfbButtons(7), 7)
})

test('keys map to X keysyms', () => {
  assert.equal(keysym('a'), 0x61)
  assert.equal(keysym('é'), 0xe9)
  assert.equal(keysym('€'), 0x0100_20ac)
  assert.equal(keysym('Enter'), 0xff0d)
  assert.equal(keysym('F5'), 0xffc2)
  assert.equal(keysym('Dead'), undefined)
  assert.equal(keysym('Unidentified'), undefined)
})
