import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { humanHolds, missingForDesktops } from './desktop-pool.ts'

/** A pool whose desktop's control file says `control`. */
function pool(control?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-pool-'))

  if (control !== undefined) {
    mkdirSync(join(dir, '1000.xdg'))
    writeFileSync(join(dir, '1000.xdg', 'instabox-control'), control)
  }

  return dir
}

const now = 1_000_000_000

test("a person holds the computer's desktop while they keep renewing control of it", () => {
  assert.equal(humanHolds(pool(`human Sam ${String(now / 1000 - 10)}\n`), now), true)
})

test('a lapsed hold or an agent-held desktop is not held', () => {
  assert.equal(humanHolds(pool(`human Sam ${String(now / 1000 - 31)}`), now), false)
  assert.equal(humanHolds(pool('agent'), now), false)
  assert.equal(humanHolds(pool(), now), false)
  assert.equal(humanHolds(join(tmpdir(), 'no-such-pool'), now), false)
})

// A Linux computer hosts desktops with what it has on PATH, and names what it lacks (#5321).
test('a computer lacking Xvnc, XFCE or the computer-use server is told what to install', () => {
  const bin = mkdtempSync(join(tmpdir(), 'desktop-bin-'))

  assert.deepEqual(missingForDesktops(bin), [
    'tigervnc-standalone-server',
    'xfce4',
    'npm install -g open-computer-use (with python3-gi, gir1.2-atspi-2.0 and at-spi2-core)',
  ])
  for (const command of ['Xvnc', 'xfce4-session', 'open-computer-use'])
    writeFileSync(join(bin, command), '')
  assert.deepEqual(missingForDesktops(`${join(tmpdir(), 'no-such-bin')}:${bin}`), [])
})
