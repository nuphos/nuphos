import assert from 'node:assert/strict'
import { test } from 'node:test'

import { OVERHEAD, keyVersion, openField, openRuns, sealField, sealName } from './envelope.ts'

import type { Place } from './envelope.ts'

const TEAM_KEY = Buffer.alloc(32, 0x55)
const key = () => TEAM_KEY
const AT: Place = {
  teamId: '64b5f1c2e4b0a1d2c3e4f501',
  kind: 'message',
  recordId: 'm-1',
  field: 'text',
}

// Made by the CLI (`apps/cli/src/envelope.rs`) for the team key 0x55 x 32.
const CLI =
  'e2e1.3.CBTrd6loKCS_Av2Nzn_gLjOapJjtZdl338f7J-zPBE9r2haB7X81doFC8PVt_v_Mlo2KQfI6J3tr3kRe0A'

test('opens what the CLI sealed', () => {
  assert.equal(keyVersion(CLI), 3)
  assert.equal(openField(key, AT, CLI), 'héllo, team 👋')
})

test('a field round trips, and legacy text passes through', () => {
  const value = sealField(TEAM_KEY, 1, AT, 'hi')

  assert.equal(Buffer.from(value.slice('e2e1.1.'.length), 'base64url').length, 2 + OVERHEAD)
  assert.equal(openField(key, AT, value), 'hi')
  assert.equal(openField(key, AT, 'plain words'), 'plain words')
})

test('a value moved, changed or from a later format does not open', () => {
  const value = sealField(TEAM_KEY, 1, AT, 'hi')

  for (const at of [
    { ...AT, teamId: '64b5f1c2e4b0a1d2c3e4f502' },
    { ...AT, kind: 'memory' as const },
    { ...AT, recordId: 'm-2' },
    { ...AT, field: 'title' },
  ])
    assert.throws(() => openField(key, at, value))
  assert.throws(() => openField(() => Buffer.alloc(32, 0x66), AT, value))
  assert.throws(() => openField(key, AT, value.slice(0, -4)))
  for (const bad of [
    'e2e2.1.AAAA',
    'e2e1.01.AAAA',
    'e2e1.1001.AAAA',
    'e2e1.1.AA=A',
    'e2e1.1.AAAA',
    `${CLI.slice(0, -1)}B`,
  ])
    assert.throws(() => openField(key, AT, bad), bad)
  assert.throws(() => sealField(TEAM_KEY, 0, AT, 'hi'))
  assert.throws(() => sealField(TEAM_KEY, 1, { ...AT, kind: 'foo' as Place['kind'] }, 'hi'))
  assert.throws(() => sealField(TEAM_KEY, 1, { ...AT, recordId: 'a|b' }, 'hi'))
})

test('a name alone opens as it was typed, and one quoted in a text cannot leave its quote', () => {
  const named = sealName(TEAM_KEY, 1, AT.teamId, 'The "blue" <team>\n')
  const open = (text: string) =>
    openRuns(text, (run, chatId) => openField(key, { ...AT, recordId: String(chatId) }, run))

  assert.match(named, /^sealed-for:name:e2e1\.1\.[\w-]+$/)
  assert.equal(open(named), 'The "blue" <team>\n')
  assert.equal(open(`{"title":"${named}"}`), '{"title":"The \\"blue\\" &lt;team>\\n"}')
})
