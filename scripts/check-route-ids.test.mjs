import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { CHANGES, REGISTRY, routeIds } from './check-route-ids.mjs'

const SCRIPT = path.join(import.meta.dirname, 'check-route-ids.mjs')
const BASE = {
  'vault.devices.list': ['get', '/vault/devices'],
  'vault.devices.delete': ['delete', '/vault/devices/:id'],
}

const render = (rows) =>
  Object.entries(rows)
    .map(([id, [method, at]]) => `  '${id}': { method: '${method}', path: ${JSON.stringify(at)} },`)
    .join('\n')

/** Runs the check in a repository whose first commit has `BASE` and whose files now have `rows`. */
function check(t, rows, changes = {}) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'route-ids-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (current) =>
    writeFileSync(path.join(cwd, REGISTRY, 'vault.routes.ts'), render(current))

  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  mkdirSync(path.join(cwd, REGISTRY), { recursive: true })
  mkdirSync(path.join(cwd, path.dirname(CHANGES)), { recursive: true })
  write(BASE)
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base', '--no-verify')
  write(rows)
  writeFileSync(path.join(cwd, CHANGES), JSON.stringify(changes))

  return spawnSync(process.execPath, [SCRIPT, git('rev-parse', 'HEAD')], { cwd, encoding: 'utf8' })
}

test('new routes and unchanged ids pass', (t) => {
  const result = check(t, { ...BASE, 'vault.devices.clear': ['delete', '/vault/devices'] })

  assert.equal(result.status, 0, result.stderr)
})

test('an id that moved to another route fails and is named', (t) => {
  const result = check(t, {
    ...BASE,
    'vault.devices.delete': ['delete', '/vault/devices'],
    'vault.devices.byId.delete': ['delete', '/vault/devices/:id'],
  })

  assert.equal(result.status, 1)
  assert.match(
    result.stderr,
    /vault\.devices\.delete was DELETE \/vault\/devices\/:id and is now DELETE \/vault\/devices\./u,
  )
})

test('a removed route fails until it is recorded', (t) => {
  const rows = { 'vault.devices.list': BASE['vault.devices.list'] }
  const result = check(t, rows)

  assert.equal(result.status, 1)
  assert.match(result.stderr, /vault\.devices\.delete was .* and is gone/u)
  assert.equal(check(t, rows, { 'vault.devices.delete': 'DELETE /vault/devices/:id' }).status, 0)
})

test('a renamed path fails until it is recorded', (t) => {
  const rows = { ...BASE, 'vault.devices.delete': ['delete', '/vault/machines/:id'] }

  assert.equal(check(t, rows).status, 1)
  assert.equal(check(t, rows, { 'vault.devices.delete': 'DELETE /vault/devices/:id' }).status, 0)
})

test('a record covers only the route it names', (t) => {
  const rows = { 'vault.devices.list': BASE['vault.devices.list'] }

  assert.equal(check(t, rows, { 'vault.devices.delete': 'DELETE /vault/other/:id' }).status, 1)
})

test('reads paths with patterns', () => {
  const rows = { 'a.b': ['get', String.raw`/a/:id{[0-9a-f]+\.json}`] }

  assert.deepEqual([...routeIds(render(rows))], [['a.b', String.raw`GET /a/:id{[0-9a-f]+\.json}`]])
})

test('reads every row of the real registry', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = path.join(import.meta.dirname, '..', REGISTRY)
  const text = readdirSync(dir)
    .filter((name) => name.endsWith('.routes.ts'))
    .map((name) => readFileSync(path.join(dir, name), 'utf8'))
    .join('\n')

  assert.equal(routeIds(text).size, text.match(/^ {2}'/gmu)?.length)
})
