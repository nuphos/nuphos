import assert from 'node:assert/strict'
import test from 'node:test'

import { getDeliveryMode } from './deliveryMode.ts'

import type { ToolPart } from './parts'

const part = (output: unknown) => ({ output }) as ToolPart

test('reads how a Computer Use call reached the app', () => {
  const text = { type: 'text', text: 'clicked' }

  assert.equal(
    getDeliveryMode(part([text, { type: 'delivery', mode: 'foreground' }])),
    'foreground',
  )
  assert.equal(getDeliveryMode(part([{ type: 'delivery', mode: 'background' }])), 'background')
  assert.equal(getDeliveryMode(part([text])), null)
  assert.equal(getDeliveryMode(part('clicked')), null)
  assert.equal(getDeliveryMode(part(undefined)), null)
})
