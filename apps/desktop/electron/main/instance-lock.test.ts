import assert from 'node:assert/strict'
import { test } from 'node:test'

import { acquireInstanceLock, UPDATE_RELAUNCH_ENV } from './instance-lock.ts'

/** An app whose lock is free from the given request on. */
const lockFreeAt = (request: number) => {
  let requests = 0

  return {
    requested: () => requests,
    requestSingleInstanceLock: () => ++requests >= request,
  }
}

const relaunched = () => ({ [UPDATE_RELAUNCH_ENV]: '1' })

test('the copy an update relaunched waits for the old copy to let go of the lock (#7907)', async () => {
  const app = lockFreeAt(4)

  assert.equal(await acquireInstanceLock(app, relaunched(), 1000, 1), true)
  assert.equal(app.requested(), 4)
})

test('an ordinary second launch gives up at once', async () => {
  const app = lockFreeAt(4)

  assert.equal(await acquireInstanceLock(app, {}, 1000, 1), false)
  assert.equal(app.requested(), 1)
})

test('an update relaunch gives up when the lock never frees', async () => {
  assert.equal(await acquireInstanceLock(lockFreeAt(Infinity), relaunched(), 5, 1), false)
})

test('the mark is read once and not passed on to children', async () => {
  const env = relaunched()

  await acquireInstanceLock(lockFreeAt(1), env, 1000, 1)

  assert.equal(UPDATE_RELAUNCH_ENV in env, false)
})
