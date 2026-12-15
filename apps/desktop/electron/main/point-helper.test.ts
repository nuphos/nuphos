import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { pointSnapshot, readSnapshot } from './point-helper.ts'

let dir = ''

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'point-helper-')))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const picture = (name = 'point-1734170000000.jpg', inside = dir) => {
  const file = path.join(inside, name)

  writeFileSync(file, 'jpeg')

  return file
}

const window = {
  app: 'Safari',
  bundleId: 'com.apple.Safari',
  title: 'Pricing',
  bounds: { x: 120, y: 60, width: 1100, height: 800 },
}

const reply = (fields: Record<string, unknown> = {}) =>
  `${JSON.stringify({
    v: 1,
    ok: true,
    file: picture(),
    width: 1600,
    height: 1000,
    display: { x: 0, y: 0, width: 1512, height: 982 },
    point: { x: 640, y: 412 },
    window,
    ...fields,
  })}\n`

test('reads a picture the helper wrote into the directory', async () => {
  assert.deepEqual(await readSnapshot(reply(), dir), {
    ok: true,
    file: path.join(dir, 'point-1734170000000.jpg'),
    width: 1600,
    height: 1000,
    display: { x: 0, y: 0, width: 1512, height: 982 },
    point: { x: 640, y: 412 },
    window,
  })
  const desktop = await readSnapshot(reply({ window: null }), dir)

  assert.equal(desktop.ok && desktop.window, null)
})

test('passes on the reasons the helper gives and nothing else', async () => {
  for (const error of ['no-screen-access', 'no-display'] as const) {
    assert.deepEqual(await readSnapshot(JSON.stringify({ v: 1, ok: false, error }), dir), {
      ok: false,
      error,
    })
  }
  for (const stdout of [
    JSON.stringify({ v: 1, ok: false, error: 'something-new' }),
    JSON.stringify({ v: 2, ok: true }),
    'null',
    '',
    'not json',
  ]) {
    assert.deepEqual(await readSnapshot(stdout, dir), { ok: false, error: 'failed' })
  }
})

test('refuses a reply that is missing or mistypes a field', async () => {
  for (const fields of [
    { width: '1600' },
    { height: Number.NaN },
    { display: { x: 0, y: 0, width: 1512 } },
    { point: null },
    { point: { x: 640 } },
    { window: { ...window, bundleId: 7 } },
    { window: { ...window, bounds: null } },
  ]) {
    assert.deepEqual(await readSnapshot(reply(fields), dir), { ok: false, error: 'failed' })
  }
})

test('accepts only a point-<n>.jpg directly inside the directory', async () => {
  const nested = path.join(dir, 'nested')
  const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), 'point-elsewhere-')))

  mkdirSync(nested)
  symlinkSync(picture('point-1.jpg', elsewhere), path.join(dir, 'point-2.jpg'))
  try {
    for (const file of [
      picture('point-1.jpg', nested),
      picture('point-1.jpg', elsewhere),
      path.join(dir, 'point-2.jpg'),
      picture('other.jpg'),
      picture('point-1.png'),
      'point-1734170000000.jpg',
      path.join(dir, 'point-3.jpg'),
      7,
    ]) {
      assert.deepEqual(await readSnapshot(reply({ file }), dir), { ok: false, error: 'failed' })
    }
  } finally {
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

test('runs the bundled helper with the point and the directory', async () => {
  const calls: unknown[] = []
  const execute = async (file: string, args: string[], options: { timeout: number }) => {
    calls.push({ file, args, options })

    return { stdout: reply() }
  }

  const result = await pointSnapshot('/bundle', dir, { x: 640, y: -12.5 }, { execute })

  assert.equal(result.ok, true)
  await pointSnapshot('/bundle', dir, { x: 1, y: 2 }, { devFake: true, execute })
  assert.deepEqual(calls, [
    {
      file: path.join('/bundle', 'point-helper'),
      args: ['snapshot', '--x', '640', '--y', '-12.5', '--out', dir],
      options: { timeout: 5_000 },
    },
    {
      file: path.join('/bundle', 'point-helper'),
      args: ['snapshot', '--x', '1', '--y', '2', '--out', dir, '--dev-fake'],
      options: { timeout: 5_000 },
    },
  ])
})

const timedOut = () => Promise.reject(new Error('timed out'))

test('a helper that fails or times out is a failed picture', async (t) => {
  t.mock.method(console, 'warn', () => 0)
  assert.deepEqual(await pointSnapshot('/bundle', dir, { x: 0, y: 0 }, { execute: timedOut }), {
    ok: false,
    error: 'failed',
  })
})
