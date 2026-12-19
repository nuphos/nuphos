import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  DSH_PROFILE_PATCH,
  PROFILE_PATCHES,
  dshCredentialKeys,
  dshLoginMethod,
  dshProfileMethod,
  dshSignedIn,
  setDefaultProvider,
} from '../image/dsh-auth.mjs'

// `.credentials.yaml` as DSH writes it after each sign-in (fictional values).
const API_KEY = 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-test\n'
const OPENCODE = 'version: 1\nrefs:\n  OPENCODE_API_KEY: "oc-test"\n'
const ACCOUNT = `version: 1
records:
  deepseek-account-platform/device:
    kind: grant
    payload:
      id: 00000000-0000-4000-8000-000000000000
  deepseek-account-platform/default:
    kind: grant
    payload:
      version: 1
      token: at-test
      issuer: https://platform.deepseek.com
`

test('only the names under refs and records are read, never a nested field or a value', () => {
  const keys = dshCredentialKeys(
    `${ACCOUNT}refs:\n  'OPENCODE_API_KEY': oc-test\n  # DEEPSEEK_API_KEY: old\n`,
  )

  assert.deepEqual([...keys.refs], ['OPENCODE_API_KEY'])
  assert.deepEqual(
    [...keys.records],
    ['deepseek-account-platform/device', 'deepseek-account-platform/default'],
  )
  assert.deepEqual(
    [
      ...dshCredentialKeys(
        '"version": 1\nrecords:\n  "deepseek-account-platform/default":\n    kind: grant\n',
      ).records,
    ],
    ['deepseek-account-platform/default'],
  )
})

test('a pre-release file holds its refs at the top, which DSH moves under refs when it loads it', () => {
  assert.deepEqual([...dshCredentialKeys('OPENCODE_API_KEY: oc-test\n').refs], ['OPENCODE_API_KEY'])
  assert.equal(dshLoginMethod('DEEPSEEK_API_KEY: sk-test\r\n'), 'api-key')
})

test('the login method follows the credential, an API key first as the shipped route takes it', () => {
  assert.equal(dshLoginMethod(API_KEY), 'api-key')
  assert.equal(dshLoginMethod(OPENCODE), 'opencode-go')
  assert.equal(dshLoginMethod(ACCOUNT), 'account')
  assert.equal(dshLoginMethod(`${API_KEY}  OPENCODE_API_KEY: oc-test\n`), 'api-key')
  // The device record DSH keeps for an account is no login of its own.
  assert.equal(
    dshLoginMethod(
      'version: 1\nrecords:\n  deepseek-account-platform/device:\n    kind: grant\n    payload:\n      id: 00000000-0000-4000-8000-000000000000\n',
    ),
    undefined,
  )
  assert.equal(dshLoginMethod('version: 1\n'), undefined)
  assert.equal(dshLoginMethod('{"token":"x"}'), undefined)
  assert.equal(dshLoginMethod(''), undefined)
})

test('the route is the overlay Nuphos wrote, the shipped one without any, unknown for another', () => {
  assert.equal(dshProfileMethod(undefined), 'api-key')
  for (const [method, patch] of Object.entries(PROFILE_PATCHES))
    assert.equal(dshProfileMethod(patch), method)
  assert.equal(dshProfileMethod('- id: acp\n  config:\n    model: x\n'), undefined)
})

test('signed in means a login for the route the profile takes', () => {
  assert.equal(dshSignedIn(API_KEY, undefined), true)
  assert.equal(dshSignedIn(OPENCODE, undefined), false)
  assert.equal(dshSignedIn(ACCOUNT, undefined), false)
  assert.equal(dshSignedIn(OPENCODE, PROFILE_PATCHES['opencode-go']), true)
  assert.equal(dshSignedIn(ACCOUNT, PROFILE_PATCHES.account), true)
  assert.equal(dshSignedIn(API_KEY, PROFILE_PATCHES.account), false)
  assert.equal(dshSignedIn(OPENCODE, '- id: acp\n'), true)
  assert.equal(dshSignedIn('version: 1\n', '- id: acp\n'), false)
})

test('setDefaultProvider writes the overlay of the method into the acp profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-dsh-auth-'))

  try {
    setDefaultProvider(home, 'opencode-go')
    assert.equal(
      await readFile(join(home, DSH_PROFILE_PATCH), 'utf8'),
      PROFILE_PATCHES['opencode-go'],
    )
    setDefaultProvider(home, 'api-key')
    assert.equal(await readFile(join(home, DSH_PROFILE_PATCH), 'utf8'), '[]\n')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
