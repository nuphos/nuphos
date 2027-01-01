import assert from 'node:assert/strict'
import { test } from 'node:test'

import { syncStepAnimations } from './syncStepAnimations.ts'

function setup() {
  const frames: (() => void)[] = []
  const animations = ['spin', 'codex-shimmer', 'pulse'].map((animationName) => ({
    animationName,
    startTime: 1234,
  }))
  let listener: ((event: { animationName: string }) => void) | undefined

  globalThis.requestAnimationFrame = (frame) => frames.push(() => frame(0))

  syncStepAnimations({
    addEventListener: (_type: string, added: typeof listener) => {
      listener = added
    },
    getAnimations: () => animations,
  } as unknown as Document)

  return {
    start: (animationName: string) => listener?.({ animationName }),
    frames,
    startTimes: () => animations.map((a) => a.startTime),
  }
}

test('the spinner and the shimmer share one start time, set once per frame', () => {
  const { start, frames, startTimes } = setup()

  start('spin')
  start('spin')
  start('codex-shimmer')
  assert.equal(frames.length, 1)
  frames.shift()?.()
  assert.deepEqual(startTimes(), [0, 0, 1234])

  start('spin')
  assert.equal(frames.length, 1)
})

test('other animations do not start a pass', () => {
  const { start, frames } = setup()

  start('pulse')
  assert.equal(frames.length, 0)
})
