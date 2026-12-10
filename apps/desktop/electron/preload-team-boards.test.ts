import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const read = (file: string) => readFileSync(join(import.meta.dirname, file), 'utf8')
const methods = (source: string, pattern: RegExp) =>
  [...source.matchAll(pattern)].map((match) => match[1]).sort()

// A component test stubs `window.api`, so only the preload itself can show that the
// real window gets the Boards bridge. A merge once dropped these two lines unnoticed.
test('the preload exposes the Team Boards bridge', () => {
  const preload = read('preload.ts')

  assert.match(preload, /import \{ teamBoardsApi \} from '\.\/preload-parts\/api-team-boards'/)
  assert.match(
    preload.slice(preload.indexOf('const api = {'), preload.indexOf('exposeInMainWorld')),
    /\.\.\.teamBoardsApi,/,
    'teamBoardsApi must be spread into the object handed to the renderer',
  )
})

test('the bridge carries every method the renderer calls on it', () => {
  const declared = methods(read('../src/api/window-team-boards.ts'), /^ {2}(\w+)\(/gm)
  const exposed = methods(read('preload-parts/api-team-boards.ts'), /^ {2}(\w+): \(/gm)

  assert.ok(declared.includes('onTeamBoardChanges'))
  assert.deepEqual(exposed, declared)
})
