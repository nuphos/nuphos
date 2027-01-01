// A member who connected Google through Composio reconnects once the team has its own client,
// against a real database: only Composio's and Google's HTTP answers are stood in for.
import { createHmac } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Collection, ObjectId } from 'mongodb'

import { config } from '@/config'
import { agentTriggers } from '@/lib/agent/trigger-db'
import { assertComposioBindingCurrent } from '@/lib/agent/trigger-service/composio'
import { encryptGoogleOAuthClientSecret } from '@/lib/byos/secrets'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { personalCredentialPendingOAuth, personalCredentials, teamByosBindings } from '@/models'
import * as delivery from '@/routes/webhook-delivery'
import { composioWebhookRoutes } from '@/routes/webhooks-composio'

import {
  claimPersonalCredential,
  listPersonalCredentials,
  ownPersonalCredentialOptions,
  stagePersonalCredentialOAuth,
  startPersonalCredentialOAuth,
  teamCredentialFor,
} from './index'

const TEAM = new ObjectId()
const OWNER = new ObjectId()
const teamId = TEAM.toHexString()
const userId = OWNER.toHexString()

let email = ''
let links = 0
let deleted: string[] = []

function answer(method: string, url: URL): unknown {
  const path = url.pathname.replace('/api/v3.1', '')

  if (url.hostname === 'oauth2.googleapis.com')
    return { access_token: 'at', refresh_token: 'rt', expires_in: 3600 }
  if (url.hostname === 'www.googleapis.com') return { id: `google-${email}`, email }
  if (method === 'DELETE') {
    deleted.push(path.split('/').at(-1)!)

    return {}
  }
  if (path === '/auth_configs') return { items: [{ id: 'ac_1' }] }
  if (path === '/connected_accounts/link')
    return { redirect_url: 'https://connect.example', connected_account_id: `ca_${++links}` }
  if (path.startsWith('/tools/execute/'))
    return { successful: true, data: { emailAddress: email }, error: null }
  if (path.startsWith('/tools/')) return { input_parameters: { properties: {} } }

  return { status: 'ACTIVE' }
}

/** Signs in to the provider; the returned function is the app claiming that sign-in. */
const approve = async (account: string) => {
  email = account
  const { state } = await startPersonalCredentialOAuth(userId, 'gmail', teamId)
  const staged = await stagePersonalCredentialOAuth('gmail', state, 'code')

  return () => claimPersonalCredential(userId, 'gmail', state, staged.code)
}
const connect = async (account: string) => (await approve(account))()
const addTeamClient = () =>
  teamByosBindings().insertOne({
    _id: TEAM,
    googleOAuthClient: {
      clientId: 'team.apps.googleusercontent.com',
      encryptedClientSecret: encryptGoogleOAuthClientSecret('secret'),
    },
  } as never)
/** A Trigger of the member on the Composio connection they hold now. */
const watch = async (enabled: boolean) => {
  const row = (await personalCredentials().findOne({ userId }))!
  const composio = {
    event: 'gmail.new_message' as const,
    credentialId: row._id.toHexString(),
    connectedAccountId: row.composioAccountId!,
    config: {},
    triggerInstanceId: `ti_${row.composioAccountId!}`,
  }

  await agentTriggers().insertOne({
    userId,
    teamId,
    triggerType: 'composio',
    enabled,
    composio,
  } as never)

  return composio
}
/** Connections are deleted at Composio in the background: allow it time, also to delete too many. */
const expectDeleted = async (ids: string[]) => {
  for (let i = 0; i < 100 && deleted.length < ids.length; i++) await Bun.sleep(20)
  await Bun.sleep(50)
  expect(deleted).toEqual(ids)
}
/** Sends a signed event for the Trigger's connection to the webhook; returns how many it reached. */
const deliver = async (binding: Awaited<ReturnType<typeof watch>>) => {
  const spy = spyOn(delivery, 'deliverToTrigger').mockResolvedValue({ kind: 'fired' })
  const id = new ObjectId().toHexString()
  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify({
    type: 'composio.trigger.message',
    metadata: {
      trigger_id: binding.triggerInstanceId,
      trigger_slug: 'GMAIL_NEW_GMAIL_MESSAGE',
      connected_account_id: binding.connectedAccountId,
    },
    data: { message_id: 'm1', thread_id: 't1' },
  })
  const signature = createHmac('sha256', config.byos.composio.webhookSecret!)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64')

  await composioWebhookRoutes.mount().request('/', {
    method: 'POST',
    headers: {
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': `v1,${signature}`,
    },
    body,
  })
  const count = spy.mock.calls.length

  spy.mockRestore()

  return count
}
const logins = async () => (await listPersonalCredentials(userId)).map((c) => c.login)

describe.skipIf(!process.env.TEST_MONGODB_URI)('moving from Composio to the team client', () => {
  const previous = { composio: { ...config.byos.composio }, linear: { ...config.byos.linear } }
  const previousKey = process.env.LINEAR_TOKEN_ENCRYPTION_KEY
  const previousUrl = config.agent.publicBackendUrl
  const fetchSpy = spyOn(globalThis, 'fetch')

  beforeAll(async () => {
    Object.assign(config.byos.composio, { apiKey: 'key', webhookSecret: 'secret' })
    process.env.LINEAR_TOKEN_ENCRYPTION_KEY = '00'.repeat(32)
    Object.assign(config.byos.linear, { encryptionKey: '00'.repeat(32) })
    Object.assign(config.agent, { publicBackendUrl: 'https://api.example.com' })
    fetchSpy.mockImplementation((async (input: string | URL, init?: RequestInit) =>
      Response.json(answer(init?.method ?? 'GET', new URL(input)))) as never)
    await connectDb()
    await personalCredentials().createIndex(
      { userId: 1, provider: 1, teamId: 1, providerUserId: 1 },
      { unique: true, name: 'personal_credentials_user_provider_team_account_unique' },
    )
    await teams().insertOne({
      _id: TEAM,
      name: 'Acme',
      ownerID: OWNER,
      createdAt: new Date(),
      members: [{ userId: OWNER, role: 'ADMINISTRATOR', joinedAt: new Date() }],
    } as never)
  })

  beforeEach(async () => {
    await personalCredentials().deleteMany({ userId })
    await agentTriggers().deleteMany({ userId })
    await teamByosBindings().deleteOne({ _id: TEAM })
    deleted = []
  })

  afterAll(async () => {
    fetchSpy.mockRestore()
    Object.assign(config.byos.composio, previous.composio)
    Object.assign(config.byos.linear, previous.linear)
    if (previousKey === undefined) delete process.env.LINEAR_TOKEN_ENCRYPTION_KEY
    else process.env.LINEAR_TOKEN_ENCRYPTION_KEY = previousKey
    Object.assign(config.agent, { publicBackendUrl: previousUrl })
    await personalCredentials().deleteMany({ userId })
    await agentTriggers().deleteMany({ userId })
    await personalCredentialPendingOAuth().deleteMany({ userId })
    await teamByosBindings().deleteOne({ _id: TEAM })
    await teams().deleteOne({ _id: TEAM })
    await closeDb()
  })

  test('reconnecting the same account replaces its Composio connection', async () => {
    const before = await connect('ada@example.com')
    const { composioAccountId } = (await personalCredentials().findOne({ userId }))!

    await addTeamClient()
    const after = await connect('ada@example.com')

    expect(await logins()).toEqual(['ada@example.com'])
    expect(after.id).toBe(before.id)
    expect((await personalCredentials().findOne({ userId }))?.composioAccountId).toBeUndefined()
    await expectDeleted([composioAccountId!])
  })

  test('connecting another account keeps the Composio connection', async () => {
    await connect('ada@example.com')
    await addTeamClient()
    await connect('bob@example.com')

    expect(await logins()).toEqual(['ada@example.com', 'bob@example.com'])
    await expectDeleted([])
  })

  test('a member already left with both connections can reconnect and keeps only one', async () => {
    await connect('ada@example.com')
    const composio = (await personalCredentials().findOne({ userId }))!

    await personalCredentials().deleteOne({ _id: composio._id })
    await addTeamClient()
    const own = await connect('ada@example.com')

    await personalCredentials().insertOne(composio)
    const after = await connect('ada@example.com')

    expect(await logins()).toEqual(['ada@example.com'])
    expect(after.id).toBe(own.id)
    await expectDeleted([composio.composioAccountId!])
  })

  test.each([true, false])(
    'a Composio connection a Trigger uses stays (Trigger enabled: %p)',
    async (enabled) => {
      const before = await connect('ada@example.com')
      const binding = await watch(enabled)

      await addTeamClient()
      const after = await connect('ada@example.com')

      expect(await deliver(binding)).toBe(enabled ? 1 : 0)
      // Now both connections exist, as for a member an earlier version left with both.
      const again = await connect('ada@example.com')

      expect(await deliver(binding)).toBe(enabled ? 1 : 0)

      // The Trigger is untouched and still accepted with the connection it was made with.
      expect((await agentTriggers().findOne({ userId }))?.enabled).toBe(enabled)
      await assertComposioBindingCurrent(binding, { userId, teamId })
      await expectDeleted([])
      // The new connection is its own row, and the one used when no account is named.
      expect(after.id).not.toBe(before.id)
      expect(again.id).toBe(after.id)
      expect((await teamCredentialFor(userId, 'gmail', teamId))?._id.toHexString()).toBe(after.id)
      // A call that names the old connection still gets it.
      expect((await teamCredentialFor(userId, 'gmail', teamId, before.id))?.composioAccountId).toBe(
        binding.connectedAccountId,
      )

      // Once the Trigger is gone, the next sign-in replaces the old connection as usual.
      await agentTriggers().deleteMany({ userId })
      await connect('ada@example.com')
      expect(await logins()).toEqual(['ada@example.com'])
      await expectDeleted([binding.connectedAccountId])
    },
  )

  test('agents are offered an account once while a Trigger keeps its Composio connection', async () => {
    const before = await connect('ada@example.com')

    await watch(true)
    await addTeamClient()
    const { id } = await connect('ada@example.com')
    const gmail = {
      provider: 'gmail',
      login: 'ada@example.com',
      connectedAt: expect.any(Date),
    }
    const unnamed = (viaComposio: boolean) =>
      teamCredentialFor(userId, 'gmail', teamId, undefined, viaComposio)

    // The member sees both, so they can disconnect either; an agent sees the team client's.
    expect(await logins()).toEqual(['ada@example.com', 'ada@example.com'])
    expect(await ownPersonalCredentialOptions(userId, teamId)).toEqual([
      { ...gmail, id, status: 'connected' },
    ] as never)
    expect(await unnamed(true)).toBeNull()

    // The same holds when that connection has to be reconnected.
    await personalCredentials().updateOne(
      { _id: new ObjectId(id) },
      { $set: { reconnectRequiredAt: new Date() } },
    )
    expect(await ownPersonalCredentialOptions(userId, teamId)).toEqual([
      { ...gmail, id, status: 'reconnect_required' },
    ] as never)
    expect(await unnamed(false)).toBeNull()
    expect(await unnamed(true)).toBeNull()

    // Naming the kept connection still reaches it, and another Composio account is unaffected.
    const named = await teamCredentialFor(userId, 'gmail', teamId, before.id, true)

    expect(named?._id.toHexString()).toBe(before.id)
    const other = { ...named!, _id: new ObjectId(), login: 'bob@example.com' }

    await personalCredentials().insertOne({ ...other, providerUserId: 'ca_bob' })
    expect((await unnamed(true))?.login).toBe('bob@example.com')
  })

  test('the replaced connection is deleted even when removing a second one fails', async () => {
    await connect('ada@example.com')
    const { composioAccountId } = (await personalCredentials().findOne({ userId }))!

    await addTeamClient()
    const claim = await approve('ada@example.com')
    // eslint-disable-next-line @typescript-eslint/unbound-method -- applied to its own collection below
    const original = Collection.prototype.findOneAndDelete
    const spy = spyOn(Collection.prototype, 'findOneAndDelete').mockImplementation(function (
      this: Collection,
      ...args: Parameters<typeof original>
    ) {
      if ('login' in args[0]) throw new Error('database went away')

      return original.apply(this, args)
    } as never)

    try {
      await expect(claim()).rejects.toThrow('database went away')
    } finally {
      spy.mockRestore()
    }
    await expectDeleted([composioAccountId!])
  })

  test('first sign-ins to one account at the same time all succeed', async () => {
    await addTeamClient()
    for (let round = 0; round < 20; round++) {
      await personalCredentials().deleteMany({ userId })
      const claims = []

      for (let i = 0; i < 4; i++) claims.push(await approve('ada@example.com'))
      await Promise.all(claims.map((claim) => claim()))

      expect(await logins()).toEqual(['ada@example.com'])
    }
  })
})
