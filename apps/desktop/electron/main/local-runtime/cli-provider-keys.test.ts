import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { fileProviderKeys } from './cli-provider-keys.ts'

function dataDir(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'cli-provider-keys-'))

  t.after(() => rmSync(dir, { recursive: true, force: true }))

  return { dir, file: path.join(dir, 'provider-keys.json') }
}

test('keys outlive the host, in a file only its account reads, until they are removed', async (t) => {
  const { dir, file } = dataDir(t)

  assert.equal(await fileProviderKeys(dir).get('a'), null)
  await fileProviderKeys(dir).set('a', 'key-a')
  // Readable by others by mistake, it is not once written again.
  chmodSync(file, 0o644)
  await fileProviderKeys(dir).set('b', 'key-b')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(await fileProviderKeys(dir).get('a'), 'key-a')
  await fileProviderKeys(dir).delete('a')
  assert.equal(await fileProviderKeys(dir).get('a'), null)
  assert.equal(await fileProviderKeys(dir).get('b'), 'key-b')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /key-a/u)
})

test('a damaged file reads as no keys, and one that cannot be read is never written over', async (t) => {
  const { dir, file } = dataDir(t)

  writeFileSync(file, '{"a":"key-a')
  assert.equal(await fileProviderKeys(dir).get('a'), null)
  rmSync(file)
  // A directory in its place: reading it fails for every account, root too.
  const blocked = path.join(dir, 'blocked')

  await fileProviderKeys(blocked).set('a', 'key-a')
  rmSync(path.join(blocked, 'provider-keys.json'))
  await fileProviderKeys(path.join(blocked, 'provider-keys.json')).set('x', 'y')
  await assert.rejects(fileProviderKeys(blocked).set('b', 'key-b'), { code: 'EISDIR' })
})
