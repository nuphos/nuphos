import { describe, expect, test } from 'bun:test'

import { onAnsweringStream } from './answering-stream'

import type { PreviewToolContext } from '../preview-tool-context'

const ctx: PreviewToolContext = { userId: 'u1', teamId: 't1', sessionId: 's1', locale: 'en' }

/** The turn's stream at each look: the last one stays. */
const streams = (...ids: (string | undefined)[]) => {
  let looks = 0

  return {
    current: () => Promise.resolve(ids[Math.min(looks++, ids.length - 1)]),
    looks: () => looks,
  }
}

describe('onAnsweringStream', () => {
  test('waits until the turn runs on the answering stream', async () => {
    const turn = streams('st-1', 'st-1', 'st-2')

    await onAnsweringStream(ctx, 'st-2', { current: turn.current, pollMs: 1 })

    expect(turn.looks()).toBe(3)
  })

  test('does not look when the answer opened no stream', async () => {
    const turn = streams('st-1')

    await onAnsweringStream(ctx, undefined, { current: turn.current })

    expect(turn.looks()).toBe(0)
  })

  test('gives up after its bound when the turn never moves', async () => {
    const turn = streams('st-1')
    const startedAt = Date.now()

    await onAnsweringStream(ctx, 'st-2', { current: turn.current, waitMs: 30, pollMs: 5 })

    expect(Date.now() - startedAt).toBeLessThan(1_000)
    expect(turn.looks()).toBeGreaterThan(1)
  })

  test('keeps looking through a failed lookup', async () => {
    let looks = 0
    const current = () =>
      ++looks === 1 ? Promise.reject(new Error('store down')) : Promise.resolve('st-2')

    await onAnsweringStream(ctx, 'st-2', { current, pollMs: 1 })

    expect(looks).toBe(2)
  })
})
