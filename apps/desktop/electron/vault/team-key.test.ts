import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { test } from 'node:test'

import { generateDeviceKey, unwrap } from './crypto.ts'
import {
  SECRET_BYTES,
  codeBytes,
  codeOf,
  deviceCode,
  newRecoveryCode,
  recoveryKeys,
  secretIn,
  unwrapTeamKey,
  wrapTeamKey,
} from './team-key.ts'

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const BYTES = Buffer.from(Array.from({ length: 20 }, (_, i) => i + 1))
// The code for the bytes 0x01..0x14; JDK 21's HKDF, X25519 and Ed25519 give the same keys and signature.
const CODE = '0410-6105-0R3G-G28A-1C60-T3GF-208H-44RM'

test('a recovery code holds 160 bits and forgives how it is typed', () => {
  assert.equal(codeOf(BYTES), CODE)
  assert.match(newRecoveryCode(), /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/)
  assert.deepEqual(codeBytes(` ${CODE.toLowerCase().replace(/0/g, 'o')} `, 20), BYTES)
  assert.deepEqual(codeBytes(CODE.replace(/-/g, ' ').replace(/1/g, 'l'), 20), BYTES)
  for (const bad of ['', CODE.slice(0, -1), `${CODE}0`, CODE.replace('R', 'U')])
    assert.throws(() => codeBytes(bad, 20), bad)
})

test('the recovery keys come from the code and the team', () => {
  const keys = recoveryKeys(CODE, TEAM)

  assert.equal(keys.privateKey.toString('base64'), 'QRTn162r6QlgkMaW6UhJLOvEVG3eTDnjdkblvrkWMhU=')
  assert.equal(keys.publicKey.toString('base64'), 'kw0Fiz+Z1m7906Cnc67snBKZ1M+G566n4+RG8Mpb904=')
  assert.equal(keys.signingKey.toString('base64'), 'xzuFGBWPVjYDTyb9A5ESAXiUq17E28EVkD3XoylD5Ng=')
  assert.equal(keys.secret.toString('base64'), 'brECWFVnd7DSYyTUXDyFcS6CzgA+Eo90m1iFY4NMGgI=')
  const signature = keys.sign('verify', TEAM, 'r-1')

  assert.equal(
    signature.toString('base64'),
    'RrWhpnJ7fnKZCgvS6bElMThqjQUfKYeijbZtA3KY2/PnuA8OzlP9yoDquQNjcs8PWA18vruMGk7T+9oxxFiqCg==',
  )
  // What the backend checks: the signature over its message, with the key the device sent.
  const signingKey = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), keys.signingKey]),
    format: 'der',
    type: 'spki',
  })

  assert.ok(
    verify(null, Buffer.from(`nuphos-e2e/v1 recovery|verify|${TEAM}|r-1`), signingKey, signature),
  )
  assert.notDeepEqual(recoveryKeys(CODE, '64b5f1c2e4b0a1d2c3e4f502').publicKey, keys.publicKey)
})

test('a team key opens only for its team and version, never as a Vault item key', () => {
  const device = generateDeviceKey()
  const key = Buffer.alloc(32, 9)
  const wrapped = wrapTeamKey(key, TEAM, 2, device.publicKey)

  assert.deepEqual(unwrapTeamKey(wrapped, TEAM, 2, device.privateKey), key)
  assert.throws(() => unwrapTeamKey(wrapped, TEAM, 1, device.privateKey))
  assert.throws(() => unwrapTeamKey(wrapped, '64b5f1c2e4b0a1d2c3e4f502', 2, device.privateKey))
  assert.throws(() => unwrapTeamKey(wrapped, TEAM, 2, generateDeviceKey().privateKey))
  assert.throws(() => unwrap(wrapped, 'nuphos-team-key', device.privateKey))
})

test('a device code carries its key and a secret, and names another key’s code', () => {
  const publicKey = Buffer.alloc(32, 0xd0)
  const secret = Buffer.from('0102030405', 'hex')
  const code = deviceCode(publicKey, secret)

  assert.equal(secret.length, SECRET_BYTES)
  assert.equal(code, '2PRD-4PP1-9E5J-638F-0410-6105')
  assert.deepEqual(secretIn(code.replace(/-/g, ' ').toLowerCase(), publicKey), secret)
  assert.equal(secretIn(code, generateDeviceKey().publicKey), null)
  assert.throws(() => secretIn(CODE, publicKey))
})
