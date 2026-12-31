import assert from 'node:assert/strict'
import test from 'node:test'

import { rfbInput } from './rtc-input.ts'

test('a pointer and a key become RFB messages', () => {
  assert.deepEqual(rfbInput('{"k":"p","x":300,"y":2,"b":1}'), Buffer.from([5, 1, 1, 44, 0, 2]))
  assert.deepEqual(rfbInput('{"k":"k","d":true,"s":65}'), Buffer.from([4, 1, 0, 0, 0, 0, 0, 65]))
})

test('anything else the viewer sends is dropped', () => {
  for (const text of [
    'not json',
    '{"k":"p","x":-1,"y":0,"b":0}',
    '{"k":"p","x":1.5,"y":0,"b":0}',
    '{"k":"p","x":70000,"y":0,"b":0}',
    '{"k":"p","x":0,"y":0,"b":256}',
    '{"k":"k","d":1,"s":65}',
    '{"k":"k","d":true,"s":4294967296}',
    '{"k":"x"}',
    'null',
  ])
    assert.equal(rfbInput(text), undefined, text)
})
