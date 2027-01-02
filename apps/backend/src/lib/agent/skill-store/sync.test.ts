import path from 'node:path'

import { describe, expect, test } from 'bun:test'

import { getScopeCacheDir } from './sync'

describe('getScopeCacheDir', () => {
  test('nests scope segments under cache root', () => {
    const dir = getScopeCacheDir('teams/abc123')

    expect(dir.endsWith(path.join('teams', 'abc123'))).toBe(true)
    expect(dir).not.toContain('..')
  })
})
