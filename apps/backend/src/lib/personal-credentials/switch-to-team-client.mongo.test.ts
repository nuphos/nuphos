// A member who connected Google through Composio reconnects once the team has its own client,
// against a real database: only Composio's and Google's HTTP answers are stood in for.
import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import { encryptGoogleOAuthClientSecret } from '@/lib/byos/secrets'
import { closeDb, connectDb } from '@/lib/db'
import { teams } from '@/lib/identity/shared'
import { personalCredentialPendingOAuth, personalCredentials, teamByosBindings } from '@/models'

import {
  claimPersonalCredential,
  listPersonalCredentials,
  stagePersonalCredentialOAuth,
  startPersonalCredentialOAuth,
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
const logins = async () => (await listPersonalCredentials(userId)).map((c) => c.login)

describe.skipIf(!process.env.TEST_MONGODB_URI)('moving from Composio to the team client', () => {
  const previous = { composio: { ...config.byos.composio }, linear: { ...config.byos.linear } }
  const previousKey = process.env.LINEAR_TOKEN_ENCRYPTION_KEY
  const previousUrl = config.agent.publicBackendUrl
  const fetchSpy = spyOn(globalThis, 'fetch')

  beforeAll(async () => {
    Object.assign(config.byos.composio, { apiKey: 'key' })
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
    expect(deleted).toEqual([composioAccountId!])
  })

  test('connecting another account keeps the Composio connection', async () => {
    await connect('ada@example.com')
    await addTeamClient()
    await connect('bob@example.com')

    expect(await logins()).toEqual(['ada@example.com', 'bob@example.com'])
    expect(deleted).toEqual([])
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
    expect(deleted).toEqual([composio.composioAccountId!])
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
