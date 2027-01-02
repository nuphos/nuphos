import { join } from 'node:path'

import { expect, test } from 'bun:test'

import { topStacks } from './stall-stacks'

const frame = (name: string, sourceURL?: string, category = 'FTL') => ({
  name,
  sourceURL,
  category,
  line: 7,
})

test('a stack carries no regular expression source, data URL or value used as a name', () => {
  const [stack] = topStacks([
    {
      frames: [
        frame('/token-abc/', undefined, 'RegExp'),
        frame('someone@example.com', join(import.meta.dir, 'a.ts')),
        frame('parse'),
        frame('run', 'data:text/javascript,secret'),
        frame('send', '/app/node_modules/ioredis/built/Redis.js'),
      ],
    },
  ])

  expect(stack).toBe(
    '1x (regexp) < (anonymous) (src/lib/a.ts:7) < parse < run < send (ioredis/built/Redis.js:7)',
  )
})

test('only the five most sampled stacks are kept, most sampled first', () => {
  const traces = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap((name, i) =>
    Array.from({ length: i + 1 }, () => ({ frames: [frame(name)] })),
  )

  expect(topStacks(traces)).toEqual(['6x f', '5x e', '4x d', '3x c', '2x b'])
})
