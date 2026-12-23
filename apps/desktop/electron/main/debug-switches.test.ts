import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DEBUG_SWITCHES, devCdpPort, refusedLaunchSwitch } from './debug-switches.ts'

const packaged = { packaged: true, debuggableBuild: false }
const has =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name)
const anything = () => true

test('a packaged build refuses every debugging switch on its command line', () => {
  for (const name of DEBUG_SWITCHES) assert.equal(refusedLaunchSwitch(has(name), packaged), name)
  assert.equal(refusedLaunchSwitch(has('remote-debugging-port'), packaged), 'remote-debugging-port')
  assert.equal(refusedLaunchSwitch(has('inspect'), packaged), 'inspect')
})

test('a packaged build starts with ordinary switches', () => {
  assert.equal(refusedLaunchSwitch(has(), packaged), undefined)
  assert.equal(
    refusedLaunchSwitch(has('no-sandbox', 'hidden', 'ozone-platform'), packaged),
    undefined,
  )
})

test('dev and the e2e suite’s debuggable package keep their DevTools port', () => {
  assert.equal(
    refusedLaunchSwitch(anything, { packaged: false, debuggableBuild: false }),
    undefined,
  )
  assert.equal(refusedLaunchSwitch(anything, { packaged: true, debuggableBuild: true }), undefined)
})

test('ATLAS_DEV_CDP_PORT opens a port only in an unpacked app', () => {
  const env = { ATLAS_DEV_CDP_PORT: '9222' }

  assert.equal(devCdpPort(env, { packaged: false }), '9222')
  assert.equal(devCdpPort(env, { packaged: true }), undefined)
  assert.equal(devCdpPort({}, { packaged: false }), undefined)
  assert.equal(devCdpPort({ ATLAS_DEV_CDP_PORT: '9222 --inspect' }, { packaged: false }), undefined)
})
