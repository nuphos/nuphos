import assert from 'node:assert/strict'
import { test } from 'node:test'

import { EnvironmentDetector } from './environment-detect.ts'
import { EnvironmentWatch } from './environment-watch.ts'

import type { Listener } from './environment-parse.ts'

function watch(
  rows: Listener[],
  resolvePath: (root: string) => Promise<string> = async (root) => root,
) {
  const detector = new EnvironmentDetector({
    list: async () => rows,
    inspect: async () => new Map(),
    isDevTools: async () => false,
  })

  return new EnvironmentWatch({ detector, resolvePath })
}

const folder: Listener[] = [
  { pid: 1, port: 5173, command: 'node', cwd: '/ws/task-a/app' },
  { pid: 2, port: 3000, command: 'node', cwd: '/Users/me/other' },
  { pid: 3, port: 8080, command: 'node', cwd: '/ws/task-a/nested/api' },
]

test('only a server inside a reported folder is kept, after it is seen twice', async () => {
  const seen = watch(folder)

  await seen.replaceTeam('team', [{ sessionId: 'task-a', rootDir: '/ws/task-a' }])
  assert.deepEqual(seen.current(), [])
  await seen.replaceTeam('team', [{ sessionId: 'task-a', rootDir: '/ws/task-a' }])
  assert.deepEqual(
    seen
      .current()
      .map((env) => env.url)
      .sort(),
    ['http://localhost:5173', 'http://localhost:8080'],
  )
  assert.equal(
    seen.current().every((env) => env.sessionId === 'task-a'),
    true,
  )
  await seen.replaceTeam('team', [])
  assert.deepEqual(seen.current(), [])
})

test('the longer folder wins when one conversation sits inside another', async () => {
  const seen = watch(folder)
  const sessions = [
    { sessionId: 'wide', rootDir: '/ws' },
    { sessionId: 'task-a', rootDir: '/ws/task-a' },
  ]

  await seen.replaceTeam('team', sessions)
  await seen.replaceTeam('team', sessions)
  assert.ok(seen.current().length > 0)
  assert.equal(
    seen.current().every((env) => env.sessionId === 'task-a'),
    true,
  )
})

test('a folder is also matched under the path the system resolved it to', async () => {
  const seen = watch(
    [{ pid: 1, port: 5173, command: 'node', cwd: '/private/ws/task-a/app' }],
    async (root) => (root === '/ws/task-a' ? '/private/ws/task-a' : root),
  )

  await seen.replaceTeam('team', [{ sessionId: 'task-a', rootDir: '/ws/task-a' }])
  await seen.replaceTeam('team', [{ sessionId: 'task-a', rootDir: '/ws/task-a' }])
  assert.equal(seen.current()[0]?.sessionId, 'task-a')
  assert.equal(seen.current()[0]?.url, 'http://localhost:5173')
})

test('a session list drops paths that are not on this computer', async () => {
  const seen = watch(folder)

  await seen.setSessions('team', [
    { sessionId: 'kept', rootDir: '/ws/task-a' },
    { sessionId: 'relative', rootDir: 'ws/task-a' },
    { sessionId: '../x', rootDir: '/ws/task-a' },
  ])
  await seen.setSessions('nope team', [{ sessionId: 'kept', rootDir: '/ws/task-a' }])
  await seen.setSessions('team', [{ sessionId: 'kept', rootDir: '/ws/task-a' }])
  assert.ok(seen.current().length > 0)
  assert.equal(
    seen.current().every((env) => env.sessionId === 'kept'),
    true,
  )
})
