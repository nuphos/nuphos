import assert from 'node:assert/strict'
import test from 'node:test'

import { createPlayer } from './audioEngine.ts'
import { createChunker, decodePcm16, encodePcm16 } from './pcm.ts'
import { liveEvents } from './protocol.ts'

test('PCM survives a round trip, clamped to full scale', () => {
  const encoded = encodePcm16(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2]))

  assert.equal(atob(encoded).length, 14)
  assert.deepEqual(
    [...decodePcm16(encoded)].map((sample) => Math.round(sample * 1000) / 1000),
    [0, 0.5, -0.5, 1, -1, 1, -1],
  )
})

test('PCM is little-endian 16-bit', () => {
  const bytes = [...atob(encodePcm16(new Float32Array([1 / 0x7fff])))].map((c) => c.charCodeAt(0))

  assert.deepEqual(bytes, [1, 0])
})

test('worklet blocks are gathered into chunks of a fixed size', () => {
  const chunks: number[][] = []
  const chunk = createChunker(3, (samples) => chunks.push([...samples]))

  chunk(new Float32Array([1, 2]))
  chunk(new Float32Array([3, 4, 5, 6, 7]))
  assert.deepEqual(chunks, [
    [1, 2, 3],
    [4, 5, 6],
  ])
})

test('server frames that are not JSON, and handles that cannot resume, yield nothing', () => {
  assert.deepEqual(liveEvents('not json'), [])
  assert.deepEqual(liveEvents('{"sessionResumptionUpdate":{"resumable":false,"newHandle":""}}'), [])
  assert.deepEqual(liveEvents('{"toolCallCancellation":{"ids":["f1"]}}'), [
    { type: 'toolCancel', ids: ['f1'] },
  ])
})

function fakeContext() {
  const started: { at: number; stopped: boolean }[] = []
  const context = {
    currentTime: 5,
    destination: {},
    createBuffer: (_channels: number, length: number, rate: number) => ({
      duration: length / rate,
      copyToChannel: () => undefined,
    }),
    createBufferSource: () => {
      const entry = { at: -1, stopped: false }

      started.push(entry)

      return {
        buffer: null,
        onended: null,
        connect: () => undefined,
        start: (at: number) => {
          entry.at = at
        },
        stop: () => {
          entry.stopped = true
        },
      }
    },
  }

  return { started, context: context as unknown as Parameters<typeof createPlayer>[0] }
}

test('model audio plays back to back, and an interruption drops what is queued', () => {
  const { started, context } = fakeContext()
  const player = createPlayer(context)

  player.play(new Float32Array(24_000))
  player.play(new Float32Array(12_000))
  assert.deepEqual(
    started.map((entry) => entry.at),
    [5, 6],
  )
  player.interrupt()
  assert.deepEqual(
    started.map((entry) => entry.stopped),
    [true, true],
  )
  player.play(new Float32Array(2_400))
  assert.equal(started.at(-1)?.at, 5)
})
