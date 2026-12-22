import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { acquireInstanceLock } from './instance-lock.ts'

/** A user data directory that holds the record of a restart into an update, or not. */
function userData(afterUpdate: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'instance-lock-'))

  if (afterUpdate) writeFileSync(join(dir, 'update-restart.json'), '{}')

  return dir
}

/** An app whose lock is free from the given request on. */
const lockFreeAt = (request: number) => {
  let requests = 0

  return {
    requested: () => requests,
    requestSingleInstanceLock: () => ++requests >= request,
  }
}

test('the copy an update relaunched waits for the old copy to let go of the lock (#7907)', async () => {
  const app = lockFreeAt(4)

  assert.equal(await acquireInstanceLock(app, userData(true), 1000, 1), true)
  assert.equal(app.requested(), 4)
})

test('a plain second launch gives up at once', async () => {
  const app = lockFreeAt(4)

  assert.equal(await acquireInstanceLock(app, userData(false), 1000, 1), false)
  assert.equal(app.requested(), 1)
})

test('an update relaunch gives up when the lock never frees', async () => {
  assert.equal(await acquireInstanceLock(lockFreeAt(Infinity), userData(true), 5, 1), false)
})
