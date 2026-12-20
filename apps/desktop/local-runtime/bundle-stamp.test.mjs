import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  bundleStamp,
  bundleState,
  digestOf,
  RUNTIME_DIR,
  RUNTIME_SOURCES,
  STAMP_SOURCES,
} from './bundle-stamp.mjs'
import { SHIM_SOURCES } from './prepare.mjs'

const ENTRY = 'node_modules/adapter/index.js'

/** Each source as a file of its own name under `dir`, in its own subdirectory where it has one. */
function sources(dir, files) {
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), `// ${file}`)
  }
}

function staged(manifest) {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'))

  writeFileSync(join(dir, 'openab'), '')
  mkdirSync(join(dir, 'adapters', 'codex', 'node_modules', 'adapter'), { recursive: true })
  writeFileSync(join(dir, 'adapters', 'codex', ENTRY), '')
  writeFileSync(
    join(dir, 'manifest.json'),
    JSON.stringify({ openab: 'openab', adapters: { codex: { entry: ENTRY } }, ...manifest }),
  )

  return dir
}

test('a bundle stamped by this prepare.mjs is ready', () => {
  assert.equal(bundleState(staged({ stamp: 'abc' }), 'abc'), 'ready')
})

test('a bundle stamped by another prepare.mjs, or never stamped, is stale', () => {
  assert.equal(bundleState(staged({ stamp: 'old' }), 'new'), 'stale')
  assert.equal(bundleState(staged({}), 'new'), 'stale')
})

test('no manifest, no openab or a missing adapter entry is missing', () => {
  assert.equal(bundleState(mkdtempSync(join(tmpdir(), 'bundle-')), 'abc'), 'missing')
  assert.equal(bundleState(staged({ stamp: 'abc', openab: null }), 'abc'), 'missing')
  assert.equal(
    bundleState(staged({ stamp: 'abc', adapters: { codex: { entry: 'gone.js' } } }), 'abc'),
    'missing',
  )
})

test('the stamp follows the pins and patches in the staging sources', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'))

  sources(dir, STAMP_SOURCES)
  const before = bundleStamp(dir)

  assert.equal(bundleStamp(dir), before)
  writeFileSync(join(dir, 'prepare.mjs'), "export const OPENAB_COMMIT = 'next'")
  assert.notEqual(bundleStamp(dir), before)
  const previous = bundleStamp(dir)

  writeFileSync(join(dir, 'claude-session-env.mjs'), '// next shell environment')
  assert.notEqual(bundleStamp(dir), previous)
  assert.notEqual(digestOf(['adapter-patches.mjs'], dir), digestOf(['skills-sync.mjs'], dir))
})

test('the stamp follows the runtime image adapters it stages', () => {
  const dir = mkdtempSync(join(tmpdir(), 'stamp-'))
  // Two levels deep, like apps/runtime/image: the attachment program sits in the backend.
  const runtimeDir = join(mkdtempSync(join(tmpdir(), 'runtime-')), 'runtime', 'image')

  sources(dir, STAMP_SOURCES)
  for (const file of RUNTIME_SOURCES) {
    mkdirSync(dirname(join(runtimeDir, file)), { recursive: true })
    writeFileSync(join(runtimeDir, file), `// ${file}`)
  }
  const before = bundleStamp(dir, runtimeDir)

  writeFileSync(join(runtimeDir, 'claude-agent-acp/patch-adapter.mjs'), '// next adapter patch')
  assert.notEqual(bundleStamp(dir, runtimeDir), before)
})

test('every staged runtime source exists in this repository', () => {
  for (const file of RUNTIME_SOURCES) assert.ok(existsSync(join(RUNTIME_DIR, file)), file)
})

/**
 * What a staged module imports from its own or its parent directory. Matching the specifier
 * alone, rather than a whole `import` line, also reads the multi-line form prettier writes
 * once a list of names grows, and a re-export, which is a dependency just the same.
 */
function localImports(files) {
  const queue = files.filter((file) => file.endsWith('.mjs'))
  const seen = new Set()

  while (queue.length) {
    const from = queue.shift()
    const source = readFileSync(join(RUNTIME_DIR, from), 'utf8')

    for (const [, name] of source.matchAll(/from '(\.{1,2}\/[\w-]+\.mjs)'/gu)) {
      // Both native adapter patchers import shared modules from the image root.
      const file = join(dirname(from), name).replaceAll('\\', '/')

      if (!seen.has(file)) {
        seen.add(file)
        queue.push(file)
      }
    }
  }

  return [...seen]
}

// A module left out of a list used to ship a runtime whose first turn died on the missing
// import, which only an end-to-end run noticed (#5250).
test('a staged module is staged with everything it imports', () => {
  for (const [name, files] of [
    ['RUNTIME_SOURCES', RUNTIME_SOURCES],
    ['SHIM_SOURCES', SHIM_SOURCES],
  ])
    for (const file of localImports(files))
      assert.ok(files.includes(file), `${file} is imported by ${name} but is not in it`)
})

test('desktop and login source changes invalidate a previously staged bundle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-stamp-'))
  const runtimeDir = join(mkdtempSync(join(tmpdir(), 'login-stamp-')), 'runtime', 'image')
  sources(dir, STAMP_SOURCES)
  for (const file of RUNTIME_SOURCES) {
    mkdirSync(dirname(join(runtimeDir, file)), { recursive: true })
    writeFileSync(join(runtimeDir, file), `// ${file}`)
  }
  for (const [base, file] of [
    [dir, 'box-desktop-mcp.mjs'],
    [dir, 'desktop-session.mjs'],
    [runtimeDir, 'claude-login.mjs'],
    [runtimeDir, 'codex-login.mjs'],
  ]) {
    const before = bundleStamp(dir, runtimeDir)
    writeFileSync(join(base, file), '// changed implementation')
    assert.notEqual(bundleStamp(dir, runtimeDir), before, file)
  }
})
