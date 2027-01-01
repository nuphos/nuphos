import assert from 'node:assert/strict'
import { test } from 'node:test'

import { syncStepAnimations } from './syncStepAnimations.ts'

function start(animationName: string) {
  let listener: (event: unknown) => void = () => {}

  syncStepAnimations({
    addEventListener: (_type: string, added: typeof listener) => {
      listener = added
    },
  } as unknown as Document)

  const animations = [
    { animationName, startTime: 1234 },
    { animationName: 'fade', startTime: 1234 },
  ]

  listener({ animationName, target: { getAnimations: () => animations } })

  return animations.map((a) => a.startTime)
}

test('the spinner and the shimmer share one start time', () => {
  assert.deepEqual(start('spin'), [0, 1234])
  assert.deepEqual(start('codex-shimmer'), [0, 1234])
})

test('other animations keep their own start time', () => {
  assert.deepEqual(start('pulse'), [1234, 1234])
})
