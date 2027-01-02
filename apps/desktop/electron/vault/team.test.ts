import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

import { generateDeviceKey } from './crypto.ts'
import { TEAM, backend, mockBackend, on, reset } from './team-backend.test-helper.ts'
import { deviceCode } from './team-key.ts'

mockBackend()
const { loadDevice, saveDevice } = await import('./device-record.ts')
const vault = await import('./vault.ts')
const team = await import('./team.ts')
const change = await import('./team-changes.ts')

const as = (name: string) => on(name, vault.enroll)
const recipientOf = async () => (await team.teamStatus(TEAM)).thisRecipientId ?? ''
const held = async () => Object.fromEntries(await team.teamKeys(TEAM))

/** The device `name` asks for the key and shows its code; this app is that device afterwards. */
async function asks(name: string) {
  await as(name)
  await team.teamJoin(TEAM)
  const { thisRecipientId, code } = await team.teamStatus(TEAM)

  assert.ok(thisRecipientId && code)

  return { id: thisRecipientId, code }
}

/** `mac`, which made the key, approves the device `name`. This app is `mac` afterwards. */
async function lets(name: string) {
  const { id, code } = await asks(name)

  await as('mac')
  await change.teamApprove(TEAM, id, code)

  return id
}

/** What an app from before these values left: version 1 without a link, for whoever holds it now. */
function unlink() {
  const [first] = backend.versions

  assert.equal(backend.versions.length, 1)
  delete first?.link
  for (const r of backend.recipients) delete r.confirm
}

beforeEach(async () => {
  reset()
  await as('mac')
})

test('an administrator makes the team key for this device, which then holds it', async () => {
  assert.equal((await team.teamStatus(TEAM)).holds, false)
  await change.teamRotate(TEAM)
  const status = await team.teamStatus(TEAM)
  const [device] = (await vault.status()).devices

  assert.equal(status.holds, true)
  assert.equal(status.version, 1)
  assert.equal(status.unlinked, false)
  assert.equal(status.code, null)
  assert.equal(status.recipients[0]?.id, status.thisRecipientId)
  assert.equal(status.recipients[0]?.keeps, true)
  assert.equal(status.recipients[0]?.fingerprint, device?.fingerprint)
  assert.equal((await team.teamKeys(TEAM)).get(1)?.length, 32)
})

test('a device gets every version with the code it shows', async () => {
  await change.teamRotate(TEAM)
  await change.teamRotate(TEAM)
  const all = await held()
  const { id, code } = await asks('cli')

  assert.equal((await team.teamStatus(TEAM)).code, code, 'the same code each time')
  await assert.rejects(held(), /does not hold/)
  await as('mac')
  const other = deviceCode(generateDeviceKey().publicKey, Buffer.alloc(5))

  await assert.rejects(change.teamApprove(TEAM, id, other), /another device/)
  await assert.rejects(change.teamApprove(TEAM, id, code.slice(1)), /not a device’s code/)
  await change.teamApprove(TEAM, id, code.toLowerCase())
  await assert.rejects(change.teamApprove(TEAM, id, code), /no longer waiting/)
  await as('cli')
  assert.deepEqual(await held(), all)
  assert.equal((await team.teamStatus(TEAM)).code, null)
})

test('a device takes the key only with the answer to its own code', async () => {
  await change.teamRotate(TEAM)
  const { id, code } = await asks('cli')

  await as('mac')
  // The right device, and another secret than the one it shows.
  await change.teamApprove(
    TEAM,
    id,
    code.replace(/.$/, (c) => (c === '0' ? '1' : '0')),
  )
  await as('cli')
  await assert.rejects(held(), /could not check/)
  assert.equal((await team.teamStatus(TEAM)).holds, false)
  await change.teamRemove(TEAM, id)
  const again = await asks('cli')

  assert.notEqual(again.code, code, 'a code is answered once')
  await as('mac')
  await change.teamApprove(TEAM, again.id, again.code)
  await as('cli')
  assert.equal((await team.teamStatus(TEAM)).holds, true)
})

test('an approved device reads later versions, and goes on from the one it read last', async () => {
  await change.teamRotate(TEAM)
  await lets('cli')
  await change.teamRotate(TEAM)
  const all = await held()

  await as('cli')
  assert.deepEqual(await held(), all)
  const newest = backend.versions.pop()

  await assert.rejects(held(), /could not check/)
  if (newest) backend.versions.push(newest)
  assert.deepEqual(await held(), all)
})

test('the next version goes to the recipients a holder vouched for, and the rest wait', async () => {
  await change.teamRotate(TEAM)
  const [cli, pad] = [await lets('cli'), await lets('pad')]

  for (const wrap of backend.versions[0]?.wraps ?? [])
    if (wrap.recipientId === pad) wrap.holder = Buffer.alloc(32).toString('base64')
  const keeps = (await team.teamStatus(TEAM)).recipients.filter((r) => r.keeps).map((r) => r.id)

  assert.deepEqual(keeps, [await recipientOf(), cli])
  await change.teamRotate(TEAM)
  assert.deepEqual(
    backend.versions.at(-1)?.wraps.map((w) => w.recipientId),
    keeps,
  )
  assert.equal(backend.recipients.find((r) => r.id === pad)?.state, 'pending')
})

test('removing a device makes the next version without it at once', async () => {
  await change.teamRotate(TEAM)
  const cli = await lets('cli')

  await change.teamRemove(TEAM, cli)
  const status = await team.teamStatus(TEAM)

  assert.equal(status.version, 2)
  assert.equal(status.rotationRequired, false)
  assert.ok(backend.versions.every((v) => v.wraps.every((w) => w.recipientId !== cli)))
})

test('a removal from a device without the key leaves the next version to a holder', async () => {
  await change.teamRotate(TEAM)
  const mac = await recipientOf()

  await lets('cli')
  await asks('pad')
  await change.teamRemove(TEAM, mac)
  const status = await team.teamStatus(TEAM)

  assert.equal(status.version, 1)
  assert.equal(status.rotationRequired, true)
})

test('a member’s removal makes the next version without their devices at once', async () => {
  await change.teamRotate(TEAM)
  const cli = await lets('cli')
  const pad = await lets('pad')
  const recipient = (id: string) => backend.recipients.find((r) => r.id === id)

  Object.assign(recipient(cli) ?? {}, { userId: 'u2' })
  await change.teamMemberRemoved(TEAM, 'u2')
  assert.equal(backend.versions.length, 2)
  assert.equal(recipient(cli)?.state, 'pending')
  assert.equal(recipient(pad)?.state, 'approved')

  await asks('phone')
  await change.teamMemberRemoved(TEAM, 'u2')
  assert.equal(backend.versions.length, 2, 'this device holds no key')
})

test('a version whose answer was lost is still this device’s own', async () => {
  for (const versions of [['1'], ['1', '2']]) {
    backend.loseAnswer = true
    await assert.rejects(change.teamRotate(TEAM), /connection closed/)
    assert.deepEqual(Object.keys(await held()), versions)
  }
  await change.teamRotate(TEAM)
  assert.equal((await team.teamStatus(TEAM)).version, 3)
})

test('a version that never reached the backend does not count', async () => {
  await change.teamRotate(TEAM)
  backend.loseAnswer = true
  await assert.rejects(change.teamRotate(TEAM))
  backend.versions.pop()
  assert.deepEqual(Object.keys(await held()), ['1'])
})

test('a team key from an older app gets one new version, which devices take with a code', async () => {
  await change.teamRotate(TEAM)
  const mac = await recipientOf()
  const cli = await lets('cli')
  const { 1: first } = await held()

  unlink()
  // As after the update: nothing is remembered yet.
  const { deviceId, privateKey } = (await loadDevice()) ?? { deviceId: '', privateKey: '' }

  await saveDevice({ deviceId, privateKey })
  const before = await team.teamStatus(TEAM)

  assert.equal(before.unlinked, true)
  assert.equal(before.holds, false)
  await assert.rejects(held(), /needs a new version first/)
  await assert.rejects(change.teamSetRecovery(TEAM), /needs a new version first/)
  await change.teamRotate(TEAM)
  const keys = await held()

  assert.equal((await team.teamStatus(TEAM)).unlinked, false)
  assert.deepEqual(keys[1], first, 'what was sealed before still opens')
  assert.deepEqual(
    backend.recipients.map((r) => [r.id, r.state]),
    [
      [mac, 'approved'],
      [cli, 'pending'],
    ],
  )
  await as('cli')
  const { code } = await team.teamStatus(TEAM)

  await as('mac')
  await change.teamApprove(TEAM, cli, code ?? '')
  await as('cli')
  assert.deepEqual(await held(), keys)
})

test('a device that accepted a linked version never goes back to one without', async () => {
  await change.teamRotate(TEAM)
  unlink()
  await assert.rejects(change.teamRotate(TEAM), /remembers a newer team key/)
  assert.equal(backend.versions.length, 1)
})

test('the recovery code, once typed back, lets in a device when every other one is gone', async () => {
  await change.teamRotate(TEAM)
  const code = await change.teamSetRecovery(TEAM)

  await assert.rejects(change.teamVerifyRecovery(TEAM, 'not a code'), /not a recovery code/)
  await assert.rejects(
    change.teamVerifyRecovery(
      TEAM,
      code.replace(/^./, (c) => (c === '0' ? '1' : '0')),
    ),
    /team’s recovery code/,
  )
  assert.equal((await change.teamVerifyRecovery(TEAM, code)).satisfied, true)
  await change.teamRotate(TEAM)
  const lost = await held()

  await assert.rejects(change.teamApproveWithCode(TEAM, code), /not waiting/)
  backend.recipients = backend.recipients.filter((r) => r.deviceId === 'recovery')
  await asks('new mac')
  await change.teamApproveWithCode(TEAM, code)
  assert.deepEqual(await held(), lost)
  const recovery = backend.recipients.find((r) => r.deviceId === 'recovery')

  assert.ok(recovery?.confirm)
  recovery.confirm.proof = Buffer.alloc(32).toString('base64')
  await asks('another mac')
  await assert.rejects(change.teamApproveWithCode(TEAM, code), /does not match this recovery code/)
})

test('a replaced recovery code gets no later version', async () => {
  await change.teamRotate(TEAM)
  await change.teamSetRecovery(TEAM)
  const old = backend.recipients.find((r) => r.deviceId === 'recovery')

  assert.equal((await team.teamStatus(TEAM)).version, 1, 'the first code replaces nothing')
  const code = await change.teamSetRecovery(TEAM)
  const status = await team.teamStatus(TEAM)

  assert.equal(status.version, 2)
  assert.equal(status.rotationRequired, false)
  assert.ok(backend.versions.at(-1)?.wraps.every((w) => w.recipientId !== old?.id))
  assert.equal((await change.teamVerifyRecovery(TEAM, code)).satisfied, true)
})

test('a server from before these values is named as the reason', async () => {
  await change.teamRotate(TEAM)
  backend.old = true
  await assert.rejects(team.teamStatus(TEAM), /Update the Nuphos server/)
})
