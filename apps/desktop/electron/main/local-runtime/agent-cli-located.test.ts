import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { findAgentCli, storeCli } from './agent-cli-find.ts'
import { loadLocatedClis, locateCliByHand } from './agent-cli-located.ts'

const nowhere = { PATH: '', HOME: '/nonexistent' }
const tool = (dir: string, script: string) => {
  const file = path.join(dir, 'my-agy')

  writeFileSync(file, script)
  chmodSync(file, 0o755)

  return file
}

const skip = process.platform === 'win32'

test('an agy picked by hand is found, also after a restart', { skip }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'located-'))
  const picked = tool(dir, '#!/bin/sh\necho 1.5.28\n')

  assert.equal(findAgentCli('antigravity', nowhere), null)
  await locateCliByHand(dir, 'antigravity', picked)
  assert.equal(findAgentCli('antigravity', nowhere), picked)
  delete storeCli.antigravity
  loadLocatedClis(dir)
  assert.equal(findAgentCli('antigravity', nowhere), picked)
  delete storeCli.antigravity
})

test('a file that does not run as a CLI is not kept', { skip }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'located-'))
  const picked = tool(dir, '#!/bin/sh\nexit 1\n')

  await assert.rejects(locateCliByHand(dir, 'antigravity', picked))
  assert.equal(findAgentCli('antigravity', nowhere), null)
})
