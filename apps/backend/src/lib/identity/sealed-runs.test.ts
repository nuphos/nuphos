import { expect, test } from 'bun:test'

import { cutUnsealed, sealedFor } from '@/lib/identity/encryption'

test('sealed text of any length a message may have is found, so it is not cut', () => {
  const long = `e2e1.1.${'A'.repeat(11_000_000)}`

  expect(cutUnsealed(long, 4_000)).toHaveLength(long.length)
  expect(sealedFor('chat', `${long} end`).startsWith('sealed-for:chat:e2e1.')).toBe(true)
  // Back to back, a run ends with its last envelope.
  const two = `e2e1.1.${'A'.repeat(59)}e2e1.2.${'B'.repeat(60)}`

  expect(sealedFor('chat', `see ${two}, end`)).toBe(`see sealed-for:chat:${two}, end`)
})
