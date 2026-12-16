// Builds point-helper on this Mac and runs its --dev-fake picture through the same reader the
// app uses (electron/main/point-helper.ts), so the two sides agree on the one JSON line.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'

import { pointSnapshot } from '../electron/main/point-helper.ts'

const mac = {
  skip: process.platform !== 'darwin' && 'point-helper is macOS only',
  timeout: 120_000,
}
let bundle = ''
let out = ''

before(() => {
  if (process.platform !== 'darwin') return
  bundle = realpathSync(mkdtempSync(path.join(tmpdir(), 'point-helper-')))
  out = path.join(bundle, 'out')
  mkdirSync(out, { mode: 0o700 })
  execFileSync('xcrun', [
    'swiftc',
    new URL('point-helper.swift', import.meta.url).pathname,
    '-o',
    path.join(bundle, 'point-helper'),
  ])
})
after(() => bundle && rmSync(bundle, { recursive: true, force: true }))

test('pictures the fake display with the window under the point', mac, async () => {
  const snapshot = await pointSnapshot(bundle, out, { x: 640, y: 412 }, { devFake: true })

  assert.equal(snapshot.ok, true)
  assert.equal(path.dirname(snapshot.file), out)
  assert.equal(statSync(snapshot.file).mode & 0o777, 0o600)
  assert.deepEqual([...readFileSync(snapshot.file).subarray(0, 3)], [0xff, 0xd8, 0xff])
  assert.deepEqual(
    { width: snapshot.width, height: snapshot.height, display: snapshot.display },
    { width: 1440, height: 900, display: { x: 0, y: 0, width: 1440, height: 900 } },
  )
  assert.deepEqual(snapshot.point, { x: 640, y: 412 })
  assert.deepEqual(snapshot.window, {
    app: 'Fixture',
    bundleId: 'dev.nuphos.point-fixture',
    title: 'Point fixture',
    bounds: { x: 200, y: 120, width: 900, height: 600 },
  })
})

test('has no window outside the fixture and no display off screen', mac, async () => {
  const desktop = await pointSnapshot(bundle, out, { x: 50, y: 50 }, { devFake: true })

  assert.equal(desktop.ok && desktop.window, null)
  assert.deepEqual(await pointSnapshot(bundle, out, { x: -5, y: 50 }, { devFake: true }), {
    ok: false,
    error: 'no-display',
  })
})

test('rejects anything but snapshot with a point and a directory', mac, () => {
  for (const args of [
    [],
    ['snapshot', '--x', '1', '--y', '2'],
    ['snapshot', '--x', 'one', '--y', '2', '--out', out],
    ['snapshot', '--x', '1', '--y', '2', '--out', out, '--crop'],
    ['snapshot', '--x', '1', '--x', '2', '--out', out],
    ['permissions'],
  ]) {
    const { status, stdout } = spawnSync(path.join(bundle, 'point-helper'), args)

    assert.equal(status, 64, args.join(' '))
    assert.equal(stdout.length, 0)
  }
})
