import { expect, test } from 'bun:test'

import { perTranscript } from './per-transcript'

const chat = { sessionId: 's', userId: 'u', transcriptUpdatedAt: new Date(1) }

const counted = () => {
  let reads = 0

  return perTranscript(async () => ++reads)
}

test('an unchanged chat is read once, a written one again', async () => {
  const read = counted()

  expect(await read(chat)).toBe(1)
  expect(await read(chat)).toBe(1)
  expect(await read({ ...chat, transcriptUpdatedAt: new Date(2) })).toBe(2)
  // A chat handed to another owner keeps its stamp; its messages moved.
  expect(await read({ ...chat, userId: 'next' })).toBe(3)
})

test('a chat without a stamp is read every time', async () => {
  const read = counted()

  expect(await read({ sessionId: 's', userId: 'u' })).toBe(1)
  expect(await read({ sessionId: 's', userId: 'u' })).toBe(2)
})
