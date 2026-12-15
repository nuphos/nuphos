import assert from 'node:assert/strict'
import { randomUUID, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, mock, test } from 'node:test'

import { fingerprint, generateDeviceKey } from './crypto.ts'
import { unwrapTeamKey } from './team-key.ts'

type Recipient = {
  id: string
  userId: string
  deviceId: string
  name: string
  publicKey: string
  computer: boolean
  state: 'pending' | 'approved'
  signingKey?: string
  verified?: boolean
}
type Wrap = { recipientId: string; wrapped: string }

const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

// The backend's Vault device and team key routes, in memory, for the signed-in `u1`.
const backend = {
  devices: [] as { id: string; name: string; publicKey: string; state: string }[],
  recipients: [] as Recipient[],
  versions: [] as { version: number; wraps: Wrap[] }[],
}
const fail = (status: number) => Object.assign(new Error(String(status)), { status })
const approved = () => backend.recipients.filter((r) => r.state === 'approved')
const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && new Set(a).size === a.length && a.every((id) => b.includes(id))
const signed = (r: Recipient, signature: string, ...parts: string[]) =>
  verify(
    null,
    Buffer.from(['nuphos-e2e/v1 recovery', ...parts].join('|')),
    {
      key: Buffer.concat([ED25519_SPKI, Buffer.from(r.signingKey ?? '', 'base64')]),
      format: 'der',
      type: 'spki',
    },
    Buffer.from(signature, 'base64'),
  )

function addToEveryVersion(recipientId: string, wraps: { version: number; wrapped: string }[]) {
  if (
    !sameIds(
      wraps.map((w) => String(w.version)),
      backend.versions.map((v) => String(v.version)),
    )
  )
    throw fail(409)
  for (const w of wraps)
    backend.versions.find((v) => v.version === w.version)?.wraps.push({ recipientId, ...w })
}

function teamKey(method: string, rest: string[], body: Record<string, unknown>) {
  const [kind, id, action] = rest
  const recovery = backend.recipients.find((r) => r.deviceId === 'recovery')

  if (!kind && method === 'GET') {
    const mine = new Set(
      approved()
        .filter((r) => r.userId === 'u1')
        .map((r) => r.id),
    )

    return {
      recipients: backend.recipients,
      versions: backend.versions.map((v) => ({
        version: v.version,
        wraps: v.wraps.filter((w) => mine.has(w.recipientId)),
      })),
      rotationRequired:
        backend.versions
          .at(-1)
          ?.wraps.some((w) => !approved().some((r) => r.id === w.recipientId)) ?? false,
      backup: {
        recoveryVerifiedAt: null,
        personalDevices: 0,
        satisfied: Boolean(recovery?.verified),
      },
    }
  }
  if (kind === 'recipients' && method === 'POST' && !id) {
    const device = backend.devices.find((d) => d.id === body.deviceId && d.state === 'enrolled')

    if (!device) throw fail(404)
    const recipient: Recipient = {
      id: randomUUID(),
      userId: 'u1',
      deviceId: device.id,
      name: device.name,
      publicKey: device.publicKey,
      computer: false,
      state: 'pending',
    }

    backend.recipients.push(recipient)

    return { recipient }
  }
  const target = backend.recipients.find((r) => r.id === id)

  if (kind === 'recipients' && action === 'approve' && target?.state === 'pending') {
    const proof = body.recoverySignature as string | undefined

    if (
      proof !== undefined &&
      !(recovery && signed(recovery, proof, 'approve', TEAM, target.id, target.publicKey))
    )
      throw fail(403)
    addToEveryVersion(target.id, body.wraps as { version: number; wrapped: string }[])
    target.state = 'approved'

    return { recipient: target }
  }
  if (kind === 'recipients' && method === 'DELETE' && target) {
    backend.recipients = backend.recipients.filter((r) => r !== target)

    return {}
  }
  if (kind === 'versions') {
    const first = !backend.versions.length
    const owed = (first ? backend.recipients.filter((r) => r.userId === 'u1') : approved()).map(
      (r) => r.id,
    )
    const wraps = body.wraps as Wrap[]

    if (body.version !== backend.versions.length + 1) throw fail(409)
    if (
      !sameIds(
        wraps.map((w) => w.recipientId),
        owed,
      )
    )
      throw fail(409)
    for (const r of backend.recipients) if (owed.includes(r.id)) r.state = 'approved'
    backend.versions.push({ version: body.version, wraps })
    for (const v of backend.versions) v.wraps = v.wraps.filter((w) => owed.includes(w.recipientId))

    return { version: body.version }
  }
  if (kind === 'recovery' && !id && method === 'GET')
    return {
      recovery: recovery && {
        id: recovery.id,
        publicKey: recovery.publicKey,
        wraps: backend.versions.flatMap((v) =>
          v.wraps
            .filter((w) => w.recipientId === recovery.id)
            .map((w) => ({ version: v.version, wrapped: w.wrapped })),
        ),
      },
    }
  if (kind === 'recovery' && method === 'PUT') {
    const fresh = randomUUID()

    addToEveryVersion(fresh, body.wraps as { version: number; wrapped: string }[])
    backend.recipients = backend.recipients.filter((r) => r !== recovery)
    backend.recipients.push({
      id: fresh,
      userId: '',
      deviceId: 'recovery',
      name: 'Recovery code',
      publicKey: body.publicKey as string,
      computer: false,
      state: 'approved',
      signingKey: body.signingKey as string,
    })

    return {}
  }
  if (kind === 'recovery' && id === 'verify' && recovery) {
    if (!signed(recovery, body.signature as string, 'verify', TEAM, recovery.id)) throw fail(409)
    recovery.verified = true

    return { backup: { recoveryVerifiedAt: 'now', personalDevices: 0, satisfied: true } }
  }
  throw fail(404)
}

function route(method: string, url: string, body: Record<string, unknown>) {
  const parts = url.split('/').slice(1)

  if (parts[0] === 'vault' && parts[1] === 'devices' && method === 'GET')
    return { devices: backend.devices }
  if (parts[0] === 'vault' && parts[1] === 'devices' && method === 'POST') {
    const device = {
      id: randomUUID(),
      name: body.name as string,
      publicKey: body.publicKey as string,
      state: 'enrolled',
    }

    backend.devices.push(device)

    return { device }
  }
  if (parts[0] === 'teams' && parts[1] === TEAM && parts[2] === 'vault' && parts[3] === 'team-key')
    return teamKey(method, parts.slice(4), body)
  throw fail(404)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-team-test-'))

mock.module('../account-request.ts', {
  namedExports: { signedIn: async () => ({ api: 'https://backend', userId: 'u1', token: 't' }) },
})
mock.module('../atlas/client.ts', {
  namedExports: {
    call: async (method: string, url: string, body?: Record<string, unknown>) =>
      structuredClone(route(method, url, structuredClone(body ?? {}))),
  },
})
mock.module('../auth/token-store.ts', {
  namedExports: { secureStorageEnabled: () => false, keychainFor: () => ({}) },
})
mock.module('../cli-config-path.ts', {
  namedExports: { DESKTOP_CONFIG_PATH: path.join(dir, 'desktop.yaml') },
})

const vault = await import('./vault.ts')
const team = await import('./team.ts')

beforeEach(async () => {
  Object.assign(backend, { devices: [], recipients: [], versions: [] })
  fs.rmSync(path.join(dir, 'vault-u1.yaml'), { force: true })
  await vault.enroll()
})

/** Another enrolled device of `u1`, a CLI say, asking for the team key. */
async function otherDevice() {
  const key = generateDeviceKey()
  const device = {
    id: randomUUID(),
    name: 'cli',
    publicKey: key.publicKey.toString('base64'),
    state: 'enrolled',
  }

  backend.devices.push(device)
  await team.teamJoin(TEAM, device.id)
  const recipient = backend.recipients.find((r) => r.deviceId === device.id)

  assert.ok(recipient)

  return { key, recipient }
}

const opens = (key: Buffer, recipientId: string, version = 1) => {
  const wrap = backend.versions
    .find((v) => v.version === version)
    ?.wraps.find((w) => w.recipientId === recipientId)

  return unwrapTeamKey(wrap?.wrapped ?? '', TEAM, version, key)
}

test('an administrator makes the team key for this device, which then holds it', async () => {
  assert.equal((await team.teamStatus(TEAM)).holds, false)
  await team.teamRotate(TEAM)
  const status = await team.teamStatus(TEAM)
  const [device] = (await vault.status()).devices

  assert.equal(status.holds, true)
  assert.equal(status.version, 1)
  assert.equal(status.recipients[0]?.id, status.thisRecipientId)
  assert.equal(status.recipients[0]?.fingerprint, device?.fingerprint)
  assert.equal((await team.teamKeys(TEAM)).get(1)?.length, 32)
})

test('a device gets every version only with the fingerprint that was compared', async () => {
  await team.teamRotate(TEAM)
  const other = await otherDevice()

  await team.teamRotate(TEAM)
  await assert.rejects(
    team.teamApprove(TEAM, other.recipient.id, fingerprint(generateDeviceKey().publicKey)),
    /key changed/,
  )
  await team.teamApprove(TEAM, other.recipient.id, fingerprint(other.key.publicKey))
  const keys = await team.teamKeys(TEAM)

  for (const version of [1, 2])
    assert.deepEqual(opens(other.key.privateKey, other.recipient.id, version), keys.get(version))
  await assert.rejects(
    team.teamApprove(TEAM, other.recipient.id, fingerprint(other.key.publicKey)),
    /no longer waiting/,
  )
})

test('the next version leaves out a removed device', async () => {
  await team.teamRotate(TEAM)
  const other = await otherDevice()

  await team.teamApprove(TEAM, other.recipient.id, fingerprint(other.key.publicKey))
  await team.teamRemove(TEAM, other.recipient.id)
  assert.equal((await team.teamStatus(TEAM)).rotationRequired, true)
  await team.teamRotate(TEAM)
  assert.deepEqual(
    backend.versions.map((v) => v.wraps.map((w) => w.recipientId)),
    [[backend.recipients[0]?.id], [backend.recipients[0]?.id]],
  )
})

test('the recovery code, once typed back, approves a new device of its own', async () => {
  await team.teamRotate(TEAM)
  const code = await team.teamSetRecovery(TEAM)

  await assert.rejects(team.teamVerifyRecovery(TEAM, 'not a code'), /not a recovery code/)
  await assert.rejects(
    team.teamVerifyRecovery(
      TEAM,
      code.replace(/^./, (c) => (c === '0' ? '1' : '0')),
    ),
    /team’s recovery code/,
  )
  assert.equal((await team.teamVerifyRecovery(TEAM, code)).satisfied, true)

  // Every device lost: a new one is approved with the code alone.
  const lost = (await team.teamKeys(TEAM)).get(1)

  backend.recipients = backend.recipients.filter((r) => r.deviceId === 'recovery')
  const other = await otherDevice()

  await team.teamApproveWithCode(TEAM, other.recipient.id, fingerprint(other.key.publicKey), code)
  assert.deepEqual(opens(other.key.privateKey, other.recipient.id), lost)
})
