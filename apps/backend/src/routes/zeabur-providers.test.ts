import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { errorHandler } from '@/lib/errors'
import { useAgentDeviceStore } from '@/lib/test/doubles/agent-devices-store'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { ZeaburProviderBinding } from '@/models'

const teamId = new ObjectId()
const userId = new ObjectId().toHexString()
const shared = { zeaburId: 'shared-team', kind: 'team' as const, name: 'Zeabur Inc.' }
let bindings: ZeaburProviderBinding[] = []
let teamRole: TeamAuthVariables['teamRole'] = 'ADMINISTRATOR'
let writes = 0
let updates: unknown[][] = []
let decrypted: string[] = []

function binding(identities: ZeaburProviderBinding['identities'], tokenSource: string) {
  return {
    id: new ObjectId(),
    identities,
    encryptedToken: {
      v: 1 as const,
      alg: 'A256GCM' as const,
      keyId: 'test',
      iv: '',
      authTag: '',
      ciphertext: tokenSource,
    },
    createdAt: new Date('2026-10-19T08:00:00Z'),
  }
}
function source(index: number) {
  const item = bindings[index]

  if (!item) throw new Error('Missing fixture binding')

  return item
}
useModels({
  teamByosBindings: () => ({
    findOne: () => ({ _id: teamId, zeaburProviders: bindings }),
    updateOne: (...args: unknown[]) => {
      writes += 1
      updates.push(args)

      return { matchedCount: 1, modifiedCount: 1 }
    },
  }),
  // The member's own Personal Credentials are listed with the options; none here.
  personalCredentials: (() => ({ find: () => ({ toArray: async () => [] }) })) as never,
})
useByosAccount({
  listZeaburProviderBindings: () => bindings,
  syncZeaburProviderBindings: () => bindings,
})
useByosSecrets({
  encryptZeaburToken: (token) => ({
    v: 1,
    alg: 'A256GCM',
    keyId: 'test',
    iv: '',
    authTag: '',
    ciphertext: token,
  }),
  decryptZeaburToken: (encrypted) => {
    decrypted.push(encrypted.ciphertext)

    return `test-token-${encrypted.ciphertext}`
  },
})
useAgentDeviceStore({ isActiveTeamMember: () => false })
useIdentity({ getTeamMembership: async () => null })

const { zeaburProvidersRoutes, publicView } = await import('@/routes/zeabur-providers')
const { getAgentCredentialOptions } = await import('@/routes/agent/credential-options')
const app = new Hono<{ Variables: TeamAuthVariables }>()

app.onError(errorHandler)
app.use('*', async (c, next) => {
  c.set('teamId', teamId.toHexString() as VerifiedTeamId)
  c.set('teamRole', teamRole)
  c.set('userId', userId)
  await next()
})
app.route('/', zeaburProvidersRoutes)
async function readProviders(response: Response) {
  const body = (await response.json()) as {
    providers: (Omit<ReturnType<typeof publicView>[number], 'createdAt'> & { createdAt: string })[]
  }

  return body.providers
}
beforeEach(() => {
  teamRole = 'ADMINISTRATOR'
  bindings = [
    binding([{ zeaburId: 'user-a', kind: 'user', name: 'Yuanlin' }, shared], 'first'),
    binding(
      [
        { zeaburId: 'user-b', kind: 'user', name: 'Matthew' },
        shared,
        { zeaburId: 'design-team', kind: 'team', name: 'Design Team' },
      ],
      'second',
    ),
    binding([{ zeaburId: 'user-c', kind: 'user', name: 'Can' }, shared], 'third'),
  ]
  writes = 0
  updates = []
  decrypted = []
})
test('GET and credential inventory expose the same five unique remote identities', async () => {
  const before = JSON.stringify(bindings)
  const response = await app.request('/')

  expect(response.status).toBe(200)
  const providers = await readProviders(response)
  const options = await getAgentCredentialOptions(teamId.toHexString(), userId)

  expect(providers).toHaveLength(5)
  expect(options.zeaburProviders).toEqual(
    providers.map(({ zeaburId, kind, name }) => ({ zeaburId, kind, name })),
  )
  expect(providers.find((row) => row.zeaburId === shared.zeaburId)).toEqual({
    ...shared,
    providerId: source(0).id.toHexString(),
    createdAt: source(0).createdAt.toISOString(),
  })
  expect(JSON.stringify(bindings)).toBe(before)
  expect(writes).toBe(0)
  expect(decrypted).toEqual([])
})
test('deduplicated metadata and credentials choose the same first token source', async () => {
  source(1).createdAt = new Date('2026-10-22T08:00:00Z')
  const response = await app.request('/shared-team/credentials')

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ zeaburId: shared.zeaburId, token: 'test-token-first' })
  expect(decrypted).toEqual(['first'])
  expect(writes).toBe(0)
})
test('remaining source becomes usable without discarding its other identities', async () => {
  bindings.shift()
  const providers = await readProviders(await app.request('/'))

  expect(providers).toHaveLength(4)
  expect(providers.find((row) => row.zeaburId === shared.zeaburId)?.providerId).toBe(
    source(0).id.toHexString(),
  )
  expect(await (await app.request('/shared-team/credentials')).json()).toEqual({
    zeaburId: shared.zeaburId,
    token: 'test-token-second',
  })
  expect(writes).toBe(0)
})
test('same-named remote teams remain distinct in both API surfaces', async () => {
  source(1).identities.push({ ...shared, zeaburId: 'different-team' })
  const providers = await readProviders(await app.request('/'))

  expect(providers).toHaveLength(6)
  expect(
    (await getAgentCredentialOptions(teamId.toHexString(), userId)).zeaburProviders,
  ).toHaveLength(6)
})
test('single-binding POST projection is compatible and unknown credentials remain 404', async () => {
  expect(publicView(source(0))).toHaveLength(2)
  expect((await app.request('/missing/credentials')).status).toBe(404)
  expect(decrypted).toEqual([])
  expect(writes).toBe(0)
})

for (const role of ['ADMINISTRATOR', 'EDITOR', 'VIEWER'] as const) {
  test(`${role} listing through a shared connector follows the credential roles`, async () => {
    teamRole = role
    const realFetch = globalThis.fetch

    globalThis.fetch = (async () => Response.json({ data: {} })) as unknown as typeof fetch
    try {
      for (const list of ['projects', 'servers']) {
        const res = await app.request(`/shared-team/${list}`)

        expect(res.status).toBe(role === 'VIEWER' ? 403 : 200)
      }
    } finally {
      globalThis.fetch = realFetch
    }
    if (role === 'VIEWER') expect(decrypted).toEqual([])
  })
}

for (const role of ['ADMINISTRATOR', 'EDITOR', 'VIEWER'] as const) {
  test(`${role} credential use is separate from connector management`, async () => {
    teamRole = role
    const credentials = await app.request('/shared-team/credentials')

    expect(credentials.status).toBe(role === 'VIEWER' ? 403 : 200)
    if (role !== 'ADMINISTRATOR') {
      expect((await app.request('/shared-team', { method: 'DELETE' })).status).toBe(403)
      expect(
        (
          await app.request('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: 'fixture-token' }),
          })
        ).status,
      ).toBe(403)
      expect(writes).toBe(0)
    }
  })
}

test('disconnecting one identity removes the whole connection, so a sync cannot bring it back', async () => {
  const id = source(1).id

  expect((await app.request('/design-team', { method: 'DELETE' })).status).toBe(204)
  expect(updates).toHaveLength(1)
  expect(updates[0]?.[1]).toMatchObject({ $pull: { zeaburProviders: { id } } })
})

const other = new ObjectId().toHexString()

function personalTo(owner: string) {
  return { memberAllowList: [owner], ownerUserId: owner, updatedAt: new Date(), updatedBy: owner }
}

function json(method: string, body: unknown) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

test("another member's personal connection is neither listed, used nor removed", async () => {
  bindings = [binding([shared], 'theirs')]
  source(0).access = personalTo(other)

  expect(await readProviders(await app.request('/'))).toEqual([])
  expect((await getAgentCredentialOptions(teamId.toHexString(), userId)).zeaburProviders).toEqual(
    [],
  )
  for (const path of ['credentials', 'projects', 'servers', 'access']) {
    expect((await app.request(`/shared-team/${path}`)).status).toBe(404)
  }
  expect((await app.request('/shared-team', { method: 'DELETE' })).status).toBe(404)
  expect(decrypted).toEqual([])
  expect(writes).toBe(0)
})

test('the owner of a personal connection uses it ahead of a shared one', async () => {
  bindings = [binding([shared], 'team'), binding([shared], 'mine')]
  source(1).access = personalTo(userId)

  expect(await (await app.request('/shared-team/credentials')).json()).toMatchObject({
    token: 'test-token-mine',
  })
  expect((await readProviders(await app.request('/')))[0]?.providerId).toBe(
    source(1).id.toHexString(),
  )
})

test('only the owner switches a connection between personal and shared', async () => {
  bindings = [binding([shared], 'mine')]
  source(0).access = personalTo(userId)
  const share = json('PUT', { memberAllowList: ['*'] })
  const shown = await app.request('/shared-team/access')

  expect(await shown.json()).toMatchObject({ ownerUserId: userId, memberAllowList: [userId] })
  expect((await app.request('/shared-team/access', share)).status).toBe(200)
  expect(JSON.stringify(updates[0])).toContain('zeaburProviders.$.access')

  writes = 0
  delete source(0).access
  expect((await app.request('/shared-team/access', share)).status).toBe(403)
  expect(writes).toBe(0)
})

for (const [share, list] of [
  [undefined, [userId]],
  [{ mode: 'private' }, [userId]],
  [{ mode: 'team' }, ['*']],
] as const) {
  test(`a new connection shared as ${share?.mode ?? 'nothing named'}`, async () => {
    const realFetch = globalThis.fetch

    globalThis.fetch = (async () =>
      Response.json({
        data: { me: { _id: 'fixture-user', name: 'Fixture' }, teams: [] },
      })) as unknown as typeof fetch
    try {
      const response = await app.request('/', json('POST', { token: 'fixture-token', share }))

      expect(response.status).toBe(201)
    } finally {
      globalThis.fetch = realFetch
    }
    const pushed = updates.at(-1)?.[1] as { $push: { zeaburProviders: ZeaburProviderBinding } }

    expect(pushed.$push.zeaburProviders.access).toMatchObject({
      ownerUserId: userId,
      memberAllowList: [...list],
    })
  })
}
