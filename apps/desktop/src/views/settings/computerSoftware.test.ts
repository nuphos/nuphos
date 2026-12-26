import assert from 'node:assert/strict'
import { test } from 'node:test'

import { softwareRows } from './computerSoftware.ts'

import type { RuntimeUpdateStatus } from '../../types/runtime-update'

const report = (over: Partial<RuntimeUpdateStatus>): RuntimeUpdateStatus => ({
  state: 'current',
  currentVersion: '0.41.5',
  latestVersion: '0.41.5',
  releaseUrl: 'https://example.com',
  agents: [],
  targets: [],
  ...over,
})

test('an outdated CLI can be updated while Nuphos itself is current', () => {
  const [nuphos, claude, codex] = softwareRows(
    report({
      agents: [
        { provider: 'claude-code', currentVersion: '2.1.99', latestVersion: '2.1.358' },
        { provider: 'codex', currentVersion: '0.90.0', latestVersion: '0.90.0' },
      ],
      targets: ['claude-code', 'codex'],
    }),
  )

  assert.equal(nuphos.updatable, false)
  assert.deepEqual([claude.id, claude.newer, claude.updatable], ['claude-code', true, true])
  assert.equal(codex.updatable, false)
})

test('a host that cannot update its CLIs shows the newer version without offering it', () => {
  const [, claude] = softwareRows(
    report({
      agents: [{ provider: 'claude-code', currentVersion: '2.1.99', latestVersion: '2.1.358' }],
    }),
  )

  assert.deepEqual([claude.newer, claude.updatable], [true, false])
})

test('an unknown or prerelease version is never called outdated', () => {
  const rows = softwareRows(
    report({
      latestVersion: undefined,
      agents: [
        { provider: 'codex', currentVersion: '0.91.0-alpha.1', latestVersion: '0.92.0' },
        { provider: 'pi', currentVersion: '1.0.0' },
      ],
      targets: ['codex', 'pi'],
    }),
  )

  assert.deepEqual(
    rows.map((row) => row.newer),
    [false, false, false],
  )
})

test('Grok updates itself and an older backend reports no CLIs', () => {
  assert.deepEqual(
    softwareRows(report({ agents: [{ provider: 'grok', currentVersion: '1.0.0' }] })).map(
      (row) => row.id,
    ),
    ['runtime'],
  )
  assert.deepEqual(softwareRows(report({ agents: undefined })), [])
  assert.deepEqual(softwareRows(undefined), [])
})
