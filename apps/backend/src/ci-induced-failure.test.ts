// Throwaway: proves a failing shared slice turns the backend job red (#5706). Never merged.
import { expect, test } from 'bun:test'

test('an induced failure in a shared slice', () => {
  expect(1).toBe(2)
})
