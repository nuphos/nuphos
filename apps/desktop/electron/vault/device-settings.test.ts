import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { atlasErrorInfo } from '../atlas/error.ts'

import { sealedCall } from './computer-call.ts'
import { withOpenedSettings } from './device-settings.ts'
import { sealedTeams } from './sealed-teams.ts'

const KEY = randomBytes(32)
const TEAM = 'team-1'
const DEVICE = 'mac'
const provider = { baseUrl: 'https://gw.example.com/v1', models: ['m'], apiKey: 'sk-fake' }
const set = { method: 'setCustomProvider', provider: 'codex', teamId: TEAM }
const seal = (args: object, method = 'setCustomProvider', device = DEVICE, teamId = TEAM) => ({
  sealed: sealedCall(
    { teamId, conversationId: device, version: 1, key: KEY },
    device,
    method,
    args as Record<string, unknown>,
  ),
})
const sealed = seal({ agent: 'codex', value: provider })

/** This computer: what its settings got, and how it answers a request. */
function computer() {
  const got: unknown[] = []
  const dir = mkdtempSync(path.join(tmpdir(), 'device-settings-'))
  const teams = sealedTeams(
    async () => new Map([[1, KEY]]),
    dir,
    () => DEVICE,
  )
  const handle = withOpenedSettings(async (request) => {
    got.push(request)

    return {}
  }, teams)!
  const refusal = (request: object) =>
    handle(request).then(
      () => assert.fail('it was not refused'),
      (error: unknown) => atlasErrorInfo(error),
    )

  return { got, handle, refusal }
}

test('a computer is given sealed settings as they were written', async () => {
  const { got, handle } = computer()
  const added = { method: 'checkCustomProvider', instanceId: 'added-1', teamId: TEAM }
  const program = { command: '/opt/agent', args: ['--acp'], env: { KEY: 'v' } }
  const custom = { method: 'setCustomAgent', teamId: TEAM }

  await handle({ ...set, value: sealed })
  await handle({
    ...added,
    value: seal({ agent: 'added-1', value: provider }, 'checkCustomProvider'),
  })
  await handle({ ...custom, agent: seal({ agent: 'custom', value: program }, 'setCustomAgent') })
  assert.deepEqual(got, [
    { ...set, value: provider },
    { ...added, value: provider },
    { ...custom, agent: program },
  ])
})

test('sealed settings work once, and only where they were made for', async () => {
  const { got, handle, refusal } = computer()

  for (const [request, why] of [
    [{ ...set, provider: 'claude-code', value: sealed }, /another agent/],
    [{ ...set, method: 'checkCustomProvider', value: seal({ agent: 'codex' }) }, /tool/],
    [{ ...set, value: seal({ agent: 'codex' }, 'setCustomProvider', 'other') }, /./],
    [{ ...set, value: seal({ agent: 'codex' }, 'setCustomProvider', DEVICE, 'team-2') }, /./],
    [{ ...set, value: { sealed: 'words' } }, /not sealed/],
    [{ ...set, value: { sealed: sealed.sealed.replace('e2e1.1.', 'e2e1.2.') } }, /version/],
  ] as const) {
    const { message, code } = await refusal(request)

    assert.match(message, why)
    assert.equal(code, 'custom_provider_not_saved')
  }
  assert.deepEqual(got, [])
  const value = seal({ agent: 'codex', value: provider })

  await handle({ ...set, value })
  assert.match((await refusal({ ...set, value })).message, /already ran/)
  assert.equal(got.length, 1)
})

test('plain settings are taken until a team was seen to encrypt; a removal always is', async () => {
  const { got, handle, refusal } = computer()
  const plain = { ...set, value: provider }
  const removal = { ...set, value: null }

  await handle(plain)
  await handle({ ...set, value: sealed })
  assert.match((await refusal(plain)).message, /update Nuphos where/)
  assert.match((await refusal({ ...plain, teamId: undefined })).message, /update Nuphos where/)
  assert.match(
    (await refusal({ ...plain, teamId: 'team-2' })).message,
    /do this from that team, or in Nuphos on the/,
  )
  await handle(removal)
  await handle({ method: 'customProvider', provider: 'codex' })
  assert.deepEqual(got.slice(2), [removal, { method: 'customProvider', provider: 'codex' }])
})
