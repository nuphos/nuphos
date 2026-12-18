import assert from 'node:assert/strict'
import test from 'node:test'

import { hostUpdateVersion, runtimeUpdatePresentation } from './runtimeUpdatePresentation.ts'

const base = {
  currentVersion: '0.1.2',
  latestVersion: '0.1.3',
  releaseUrl: 'https://github.com/zeabur/nuphos-runtime/releases/tag/v0.1.3',
}

test('an available update points to the host that runs the runtime', () => {
  const view = runtimeUpdatePresentation({ ...base, state: 'available' as const }, true)

  assert.match(view.detail, /host/)
  assert.equal(view.version, '0.1.3')
})
test('queued and rolling updates describe the actual state', () => {
  assert.match(
    runtimeUpdatePresentation({ ...base, state: 'waiting' }, false).detail,
    /Enable/,
  )
  assert.equal(
    runtimeUpdatePresentation({ ...base, state: 'updating' }, true).title,
    'Updating runtime…',
  )
})

test('a host back on the latest version clears the update an earlier read offered', () => {
  assert.equal(hostUpdateVersion({ state: 'available', latestVersion: '0.8.3' }), '0.8.3')
  assert.equal(hostUpdateVersion({ state: 'failed', latestVersion: '0.8.3' }), '0.8.3')
  assert.equal(hostUpdateVersion({ state: 'available' }), '')
  // After the update the host reports 0.8.3 and the backend answers current.
  assert.equal(hostUpdateVersion({ state: 'current', latestVersion: '0.8.3' }), undefined)
  assert.equal(hostUpdateVersion({ state: 'unknown' }), undefined)
  assert.equal(hostUpdateVersion(undefined), undefined)
})
