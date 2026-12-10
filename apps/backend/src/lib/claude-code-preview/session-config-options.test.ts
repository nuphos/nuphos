import { expect, test } from 'bun:test'

import { choiceList } from './session-config-options'

test('a refusal says what an alias stands for, so opus is not mistaken for an older pinned id', () => {
  expect(
    choiceList([
      { value: 'opus', name: 'Opus 5.5', description: 'For complex work' },
      { value: 'claude-opus-5', name: 'Opus 5' },
      { value: 'haiku', name: 'haiku' },
    ]),
  ).toBe('opus (Opus 5.5 — For complex work), claude-opus-5 (Opus 5), haiku')
})

test('a version only in the description reaches the refusal', () => {
  expect(
    choiceList([
      { value: 'opus', name: 'Opus', description: 'Opus 5.5 · Best for everyday · $4/$20' },
    ]),
  ).toBe('opus (Opus — Opus 5.5)')
})
