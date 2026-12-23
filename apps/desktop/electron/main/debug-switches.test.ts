import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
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

test('main.ts no longer reads ATLAS_DEV_CDP_PORT itself', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '../main.ts'), 'utf8')

  assert.doesNotMatch(main, /ATLAS_DEV_CDP_PORT|remote-debugging-port/)
})

test('the launch guard runs before app-paths, so before any other module', () => {
  const paths = fs.readFileSync(path.join(import.meta.dirname, 'app-paths.ts'), 'utf8')
  const firstImport = paths.split('\n').find((line) => line.startsWith('import '))

  assert.equal(firstImport, "import './launch-guard.ts'")
})

test('packaged builds ignore --inspect, and only an e2e build sets the debuggable flag', () => {
  const desktop = path.join(import.meta.dirname, '../..')
  const pkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8')) as {
    build: { electronFuses?: Record<string, boolean> }
  }
  const vite = fs.readFileSync(path.join(desktop, 'vite.config.ts'), 'utf8')

  assert.equal(pkg.build.electronFuses?.enableNodeCliInspectArguments, false)
  assert.match(
    vite,
    /__NUPHOS_DEBUGGABLE_BUILD__: JSON\.stringify\(\s*process\.env\.NUPHOS_DEBUGGABLE_BUILD === '1',?\s*\)/,
  )
})
