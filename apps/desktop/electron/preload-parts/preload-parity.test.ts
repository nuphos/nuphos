import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

function collectTsFiles(dir: string): string[] {
  const out: string[] = []

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)

    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full))
    } else if (
      (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.test.tsx')
    ) {
      out.push(full)
    }
  }

  return out
}

function collectExposedMethods(filePath: string, visited: Set<string>, out: Set<string>): void {
  const resolved = resolve(filePath)

  if (visited.has(resolved)) return
  visited.add(resolved)

  const src = readFileSync(resolved, 'utf8')
  const imports = new Map<string, string>()

  for (const match of src.matchAll(
    /import\s+\{\s*([a-zA-Z0-9_]+)\s*\}\s+from\s+'(\.[^']+)'/g,
  )) {
    const rel = match[2].endsWith('.ts') ? match[2] : `${match[2]}.ts`

    imports.set(match[1], resolve(dirname(resolved), rel))
  }

  for (const spread of src.matchAll(/^ {2}\.\.\.([a-zA-Z0-9_]+)/gm)) {
    const target = imports.get(spread[1])

    assert.ok(target, `Spread symbol ${spread[1]} in ${resolved} is not imported`)
    collectExposedMethods(target, visited, out)
  }

  for (const prop of src.matchAll(/^ {2}([a-zA-Z0-9_]+)\s*(?::|\()/gm)) {
    out.add(prop[1])
  }
}

test('every window.api.<method> referenced in src/ is wired into electron/preload.ts', () => {
  const electronDir = resolve(import.meta.dirname, '..')
  const exposed = new Set<string>()

  collectExposedMethods(join(electronDir, 'preload.ts'), new Set(), exposed)

  const srcDir = resolve(electronDir, '../src')
  const referenced = new Set<string>()

  for (const file of collectTsFiles(srcDir)) {
    const content = readFileSync(file, 'utf8')

    for (const match of content.matchAll(/window\.api\.([a-zA-Z0-9_]+)/g)) {
      referenced.add(match[1])
    }
  }

  const missing = [...referenced].filter((name) => !exposed.has(name)).sort()

  assert.deepEqual(missing, [])
  assert.ok(referenced.size > 0)
  assert.equal(exposed.has('fileTransferListDownloads'), true)
  assert.equal(exposed.has('atlasBindUptimeKumaInstance'), true)
  assert.equal(exposed.has('atlasDeleteBetterStackMonitor'), true)
  assert.equal(exposed.has('atlasListDatabaseConnections'), false)
})
