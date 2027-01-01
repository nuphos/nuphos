// The backend's Vault device and team key routes, in memory, for the signed-in `u1` of one team.
// This app's Vault device is a file a test swaps, to act as one device after another.
import { randomUUID, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock } from 'node:test'

import type { Confirm } from './team-proof.ts'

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
  confirm?: Confirm
}
type Wrap = { recipientId: string; wrapped: string; holder?: string }
type Version = { version: number; link?: string; wraps: Wrap[] }
type Body = Record<string, unknown>

export const TEAM = '64b5f1c2e4b0a1d2c3e4f501'
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

export const backend = {
  devices: [] as { id: string; name: string; publicKey: string; state: string }[],
  recipients: [] as Recipient[],
  versions: [] as Version[],
  /** The next version is made, but its answer never arrives. */
  loseAnswer: false,
  /** From before versions had a link. */
  old: false,
}
const fail = (status: number) => Object.assign(new Error(String(status)), { status })
const approved = () => backend.recipients.filter((r) => r.state === 'approved')
const recoveryOf = () => backend.recipients.find((r) => r.deviceId === 'recovery')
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

/** A recipient's copy of every version, with its values once the newest version has a link. */
function give(recipient: Recipient, body: Body) {
  const wraps = body.wraps as { version: number; wrapped: string }[]
  const proofs = body.proofs as { holder: string; confirm: string } | undefined
  const newest = backend.versions.at(-1)
  const numbers = (of: { version: number }[]) => of.map((v) => String(v.version))

  if (!newest || !sameIds(numbers(wraps), numbers(backend.versions))) throw fail(409)
  if (newest.link && !proofs) throw fail(409)
  for (const { version, wrapped } of wraps)
    backend.versions
      .find((v) => v.version === version)
      ?.wraps.push({
        recipientId: recipient.id,
        wrapped,
        ...(version === newest.version && { holder: proofs?.holder }),
      })
  recipient.state = 'approved'
  recipient.confirm = proofs && { version: newest.version, proof: proofs.confirm }
}

function read() {
  const newest = backend.versions.at(-1)
  const ids = approved().map((r) => r.id)

  return {
    ...(!backend.old && { link: newest?.link ?? null }),
    recipients: backend.recipients.map((r) => ({
      ...r,
      holder: newest?.wraps.find((w) => w.recipientId === r.id)?.holder,
    })),
    versions: backend.versions,
    rotationRequired: newest?.wraps.some((w) => !ids.includes(w.recipientId)) ?? false,
    backup: {
      recoveryVerifiedAt: null,
      personalDevices: 0,
      satisfied: Boolean(recoveryOf()?.verified),
    },
  }
}

function newVersion(body: Body) {
  const wraps = body.wraps as Wrap[]
  const waiting = (body.waiting ?? []) as string[]
  const got = wraps.map((w) => w.recipientId)
  const newest = backend.versions.at(-1)

  if (body.version !== backend.versions.length + 1 || (newest?.link && !body.link)) throw fail(409)
  if (
    newest &&
    !sameIds(
      [...got, ...waiting],
      approved().map((r) => r.id),
    )
  )
    throw fail(409)
  backend.versions.push({ version: body.version, link: body.link as string, wraps })
  for (const r of backend.recipients) {
    if (got.includes(r.id)) r.state = 'approved'
    else if (waiting.includes(r.id)) Object.assign(r, { state: 'pending', confirm: undefined })
  }
  backend.recipients = backend.recipients.filter(
    (r) => r.deviceId !== 'recovery' || !waiting.includes(r.id),
  )
  for (const v of backend.versions) v.wraps = v.wraps.filter((w) => got.includes(w.recipientId))
  if (backend.loseAnswer) {
    backend.loseAnswer = false
    throw new Error('the connection closed')
  }

  return { version: body.version }
}

function recoveryKey(method: string, action: string | undefined, body: Body) {
  const recovery = recoveryOf()

  if (method === 'GET')
    return {
      recovery: recovery && {
        id: recovery.id,
        publicKey: recovery.publicKey,
        confirm: recovery.confirm,
        wraps: backend.versions.flatMap((v) =>
          v.wraps
            .filter((w) => w.recipientId === recovery.id)
            .map((w) => ({ version: v.version, wrapped: w.wrapped })),
        ),
      },
    }
  if (method === 'PUT') {
    const fresh: Recipient = {
      id: randomUUID(),
      userId: '',
      deviceId: 'recovery',
      name: 'Recovery code',
      publicKey: body.publicKey as string,
      computer: false,
      state: 'approved',
      signingKey: body.signingKey as string,
    }

    give(fresh, body)
    backend.recipients = [...backend.recipients.filter((r) => r !== recovery), fresh]

    return {}
  }
  if (action !== 'verify' || !recovery) throw fail(404)
  if (!signed(recovery, body.signature as string, 'verify', TEAM, recovery.id)) throw fail(409)
  recovery.verified = true

  return { backup: { recoveryVerifiedAt: 'now', personalDevices: 0, satisfied: true } }
}

function recipients(method: string, [id, action]: string[], body: Body) {
  if (method === 'POST' && !id) {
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

  if (!target) throw fail(404)
  if (method === 'DELETE') {
    backend.recipients = backend.recipients.filter((r) => r !== target)

    return {}
  }
  const proof = body.recoverySignature as string | undefined
  const recovery = recoveryOf()

  if (action !== 'approve' || target.state !== 'pending') throw fail(409)
  if (
    proof !== undefined &&
    !(recovery && signed(recovery, proof, 'approve', TEAM, target.id, target.publicKey))
  )
    throw fail(403)
  give(target, body)

  return { recipient: target }
}

function route(method: string, url: string, body: Body) {
  const [area = '', , ...rest] = url.split('/').slice(1)

  if (area === 'vault' && method === 'GET') return { devices: backend.devices }
  if (area === 'vault' && method === 'POST') {
    const device = {
      id: randomUUID(),
      name: body.name as string,
      publicKey: body.publicKey as string,
      state: 'enrolled',
    }

    backend.devices.push(device)

    return { device }
  }
  const [, , kind, ...more] = rest

  if (!url.startsWith(`/teams/${TEAM}/vault/team-key`)) throw fail(404)
  if (!kind) return read()
  if (kind === 'recipients') return recipients(method, more, body)
  if (kind === 'versions') return newVersion(body)

  return recoveryKey(method, more[0], body)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-team-test-'))
const file = path.join(dir, 'vault-u1.yaml')
const files = new Map<string, string>()
let now = ''

/** Stands this backend and a throwaway device file in for the real ones. Call before importing. */
export function mockBackend() {
  mock.module('../account-request.ts', {
    namedExports: { signedIn: async () => ({ api: 'https://backend', userId: 'u1', token: 't' }) },
  })
  mock.module('../atlas/client.ts', {
    namedExports: {
      call: async (method: string, url: string, body?: Body) =>
        structuredClone(route(method, url, structuredClone(body ?? {}))),
    },
  })
  mock.module('../auth/token-store.ts', {
    namedExports: { secureStorageEnabled: () => false, keychainFor: () => ({}) },
  })
  mock.module('../cli-config-path.ts', {
    namedExports: { DESKTOP_CONFIG_PATH: path.join(dir, 'desktop.yaml') },
  })
}

export function reset() {
  Object.assign(backend, {
    devices: [],
    recipients: [],
    versions: [],
    loseAnswer: false,
    old: false,
  })
  files.clear()
  fs.rmSync(file, { force: true })
}

/** Carries on as the device `name`, which enrols the first time. */
export async function on(name: string, enroll: () => Promise<unknown>) {
  if (fs.existsSync(file)) files.set(now, fs.readFileSync(file, 'utf8'))
  now = name
  const mine = files.get(name)

  if (mine) return fs.writeFileSync(file, mine)
  fs.rmSync(file, { force: true })
  await enroll()
}
