import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { config } from '@/config'
import * as composioClient from '@/lib/composio'
import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { AppError } from '@/lib/errors'
import { composioToolProvider } from '@/lib/personal-credentials/composio'
import { accountKeyOf } from '@/lib/personal-credentials/account-key'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAuthMiddleware } from '@/lib/test/doubles/auth-middleware'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useHeldAccounts } from '@/lib/test/doubles/held-accounts'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'

import { composioRoutes, personalCredentialTokenRoutes } from './personal-credential-handouts'
import { personalCredentialRoutes } from './personal-credentials'

import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { AuthVariables } from '@/middleware/auth'
import type { Context, Next } from 'hono'

// Gmail and Google Drive through Nuphos's Composio project, for teams without
// their own Google OAuth client. Composio's API is mocked: no key is used.
/** What the handouts noted, as [conversation, account]; `noteFails` breaks the write. */
let noted: [string, string][] = []
let noteFails = false

useHeldAccounts({
  handOut: async (sessionId, given) => {
    if (noteFails) throw new Error('write failed')
    noted.push([sessionId, given.account])

    return given
  },
})
useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })

type Doc = Record<string, unknown>

const pending: Doc[] = []
const saved: Doc[] = []

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('$exists' in value) return (doc[key] !== undefined) === value.$exists
      if ('$gt' in value) return (doc[key] as Date) > (value.$gt as Date)
    }

    return doc[key] === value
  })
}

function collection(rows: Doc[]) {
  return {
    insertOne: (doc: Doc) => Promise.resolve(rows.push(doc)),
    findOne: (filter: Doc) => Promise.resolve(rows.find((doc) => matches(doc, filter)) ?? null),
    find: (filter: Doc) => ({
      toArray: () => Promise.resolve(rows.filter((doc) => matches(doc, filter))),
    }),
    countDocuments: (filter: Doc) =>
      Promise.resolve(rows.filter((doc) => matches(doc, filter)).length),
    findOneAndDelete: (filter: Doc) => {
      const index = rows.findIndex((doc) => matches(doc, filter))

      return Promise.resolve(index < 0 ? null : rows.splice(index, 1)[0])
    },
    findOneAndUpdate: (
      filter: Doc,
      update: { $set: Doc; $unset?: Doc; $setOnInsert?: Doc },
      options?: { upsert?: boolean; returnDocument?: 'before' | 'after' },
    ) => {
      const doc = rows.find((row) => matches(row, filter))
      const before = doc ? { ...doc } : null

      if (doc) Object.assign(doc, update.$set)
      else if (options?.upsert) rows.push({ ...filter, ...update.$setOnInsert, ...update.$set })
      else return Promise.resolve(null)
      const row = doc ?? rows.at(-1)!

      for (const key of Object.keys(update.$unset ?? {})) delete row[key]

      return Promise.resolve(options?.returnDocument === 'after' ? (doc ?? null) : before)
    },
    deleteOne: (filter: Doc) => {
      const index = rows.findIndex((doc) => matches(doc, filter))

      if (index >= 0) rows.splice(index, 1)

      return Promise.resolve({ deletedCount: index < 0 ? 0 : 1 })
    },
  }
}

const TEAM = new ObjectId().toHexString()
const OTHER_TEAM = new ObjectId().toHexString()
let teamClient: Doc | null = null

useModels({
  personalCredentialPendingOAuth: () => collection(pending),
  personalCredentials: () => collection(saved),
  teamByosBindings: () => ({
    findOne: () => Promise.resolve(teamClient ? { googleOAuthClient: teamClient } : null),
  }),
})
useIdentity({
  getTeamMembership: (userId: string, teamId: string) =>
    Promise.resolve(
      [TEAM, OTHER_TEAM].includes(teamId) && userId !== 'outsider'
        ? { role: 'MEMBER', team: { id: teamId, name: 'Acme' } }
        : null,
    ),
})
const fakeSeal = (plaintext: string) => ({ plaintext }) as unknown as EncryptedSecret

useByosSecrets({
  decryptGoogleOAuthClientSecret: (e: EncryptedSecret) =>
    (e as unknown as { plaintext: string }).plaintext,
  encryptLinearSecret: fakeSeal,
  decryptLinearSecret: (e: EncryptedSecret) => (e as unknown as { plaintext: string }).plaintext,
})
useAuthMiddleware({
  requireAuth: async (c: Context<{ Variables: AuthVariables }>, next: Next) => {
    c.set('userId', c.req.header('x-test-user') ?? '')
    await next()
  },
})

const saveConfig = {
  ...config.byos.composio,
  publicBackendUrl: config.agent.publicBackendUrl,
  linearKey: config.byos.linear.encryptionKey,
}
const COMPOSIO = { apiKey: 'composio-key' }
const noComposio = { apiKey: undefined }
const authConfigSpy = spyOn(composioClient, 'composioAuthConfigId').mockImplementation(
  async (toolkit) => `ac_${toolkit}`,
)

Object.assign(config.agent, { publicBackendUrl: 'https://api.nuphos.test/' })
// Seals a team-client grant's PKCE verifier.
Object.assign(config.byos.linear, { encryptionKey: 'k' })
afterAll(() => {
  authConfigSpy.mockRestore()
  const { publicBackendUrl, linearKey, ...composio } = saveConfig

  Object.assign(config.byos.composio, composio)
  Object.assign(config.byos.linear, { encryptionKey: linearKey })
  Object.assign(config.agent, { publicBackendUrl })
})

// Composio's API: every request is recorded; the account is ACTIVE unless a test says otherwise.
const requests: { method: string; path: string; key: string | null; body: Doc | null }[] = []
let accountStatus = 'ACTIVE'
let gmailEmail: string | null = 'alice@gmail.test'
const fetchSpy = spyOn(globalThis, 'fetch')

afterAll(() => fetchSpy.mockRestore())
fetchSpy.mockImplementation(((input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input))

  if (url.host !== 'backend.composio.dev') return Promise.reject(new Error(`unexpected ${url}`))
  const path = url.pathname.replace('/api/v3.1', '') + url.search
  const method = init?.method ?? 'GET'

  requests.push({
    method,
    path,
    key: new Headers(init?.headers).get('x-api-key'),
    body: init?.body ? (JSON.parse(init.body as string) as Doc) : null,
  })
  if (path === '/connected_accounts/link') {
    return Promise.resolve(
      Response.json(
        { redirect_url: 'https://connect.composio.dev/link/lk_1', connected_account_id: 'ca_new' },
        { status: 201 },
      ),
    )
  }
  if (path === '/tools/GMAIL_REPLY_TO_THREAD') {
    // The declared parameters of the real tool (docs.composio.dev/toolkits/gmail): there is no `body`.
    const names = ['thread_id', 'cc', 'bcc', 'is_html', 'user_id', 'timezone', 'attachment']

    names.push('message_body', 'recipient_email', 'extra_recipients', 'include_signature')

    return Promise.resolve(
      Response.json({
        input_parameters: {
          type: 'object',
          required: ['thread_id'],
          properties: Object.fromEntries(names.map((n) => [n, {}])),
        },
      }),
    )
  }
  if (path === '/tools/GMAIL_SCHEMA_DOWN') {
    return Promise.resolve(Response.json({ error: { message: 'down' } }, { status: 500 }))
  }
  if (method === 'GET' && path.startsWith('/tools/')) {
    // Every other tool declares the arguments these tests send.
    const names = ['query', 'subject', 'body', 'comment', 'message_id', 'to', 'attachment']

    return Promise.resolve(
      Response.json({
        input_parameters: { properties: Object.fromEntries(names.map((n) => [n, {}])) },
      }),
    )
  }
  if (method === 'GET') return Promise.resolve(Response.json({ status: accountStatus }))
  if (method === 'DELETE') return Promise.resolve(Response.json({ success: true }))
  if (path === '/tools/execute/GOOGLECALENDAR_GET_CURRENT_USER') {
    return Promise.resolve(
      Response.json({ successful: true, data: { email: 'alice@gmail.test' }, error: null }),
    )
  }
  // Composio answers Microsoft's profile tools with Graph's /me object under `data`.
  if (path === '/tools/execute/OUTLOOK_GET_PROFILE') {
    return Promise.resolve(
      Response.json({
        successful: true,
        data: { mail: 'alice@outlook.test', userPrincipalName: 'alice@contoso.test' },
        error: null,
      }),
    )
  }
  if (path === '/tools/execute/ONE_DRIVE_LIST_DRIVES') {
    return Promise.resolve(
      Response.json({
        successful: true,
        data: { value: [{ owner: { user: { email: 'alice@onedrive.test' } } }] },
        error: null,
      }),
    )
  }
  if (path === '/tools/execute/GMAIL_NO_SUCH_TOOL') {
    return Promise.resolve(
      Response.json({ error: { message: 'Tool GMAIL_NO_SUCH_TOOL not found' } }, { status: 404 }),
    )
  }
  if (path === '/tools/execute/GMAIL_GET_PROFILE') {
    return Promise.resolve(
      Response.json({ successful: true, data: { emailAddress: gmailEmail }, error: null }),
    )
  }

  return Promise.resolve(Response.json({ successful: true, data: { ok: 1 }, error: null }))
}) as typeof fetch)

const app = new Hono<{ Variables: AuthVariables }>()

app.onError((error, c) =>
  error instanceof AppError
    ? c.json({ code: error.code }, error.status as 400)
    : c.json({ code: 'internal' }, 500),
)
app.route('/personal-credentials', personalCredentialRoutes)
app.route('/personal-credentials', personalCredentialTokenRoutes)
app.route('/composio', composioRoutes)

const as = (userId: string) => ({ 'x-test-user': userId, 'content-type': 'application/json' })

async function start(provider: string, userId = 'alice') {
  return app.request(`/personal-credentials/${provider}/start`, {
    method: 'POST',
    headers: as(userId),
    body: JSON.stringify({ teamId: TEAM }),
  })
}

/** Composio's return to the callback; gives the deep link the page opens. */
async function callback(provider: string, query: string): Promise<URL> {
  const html = await (
    await app.request(`/personal-credentials/${provider}/callback?${query}`)
  ).text()
  const href = /location\.href = "([^"]+)"/u.exec(html)?.[1] ?? ''

  return new URL(JSON.parse(`"${href}"`) as string)
}

const turn = (actor: string, humanTurn: boolean, teamId = TEAM) =>
  mintPreviewMcpToken({
    userId: actor,
    conversationOwnerUserId: 'owner',
    sessionId: 'conv-1',
    teamId,
    apiOrigin: 'https://backend.test',
    humanTurn,
  })

function execute(token: string, body: Doc) {
  return app.request('/composio/execute', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const connection = (userId: string, provider: string, id: string, teamId = TEAM) => ({
  _id: new ObjectId(),
  userId,
  provider,
  teamId,
  providerUserId: id,
  login: `${userId}@gmail.test`,
  composioAccountId: id,
  encryptedRefreshToken: null,
  accessTokenExpiresAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
})

beforeEach(() => {
  noted = []
  noteFails = false
  Object.assign(config.byos.composio, COMPOSIO)
  teamClient = null
  accountStatus = 'ACTIVE'
  gmailEmail = 'alice@gmail.test'
  pending.length = 0
  saved.length = 0
  requests.length = 0
})

describe('connecting through Composio', () => {
  test('a team without its own client connects with one Connect Link, and nothing but the account id is kept', async () => {
    const res = await start('gmail')
    const { state, authorizeUrl } = (await res.json()) as { state: string; authorizeUrl: string }

    expect(authorizeUrl).toBe('https://connect.composio.dev/link/lk_1')
    expect(requests[0]).toEqual({
      method: 'POST',
      path: '/connected_accounts/link',
      key: 'composio-key',
      body: {
        auth_config_id: 'ac_gmail',
        user_id: `${TEAM}:alice`,
        callback_url: `https://api.nuphos.test/personal-credentials/gmail/callback?state=${state}`,
      },
    })

    // An account id in the callback URL is ignored: only the one the link created is checked.
    const link = await callback(
      'gmail',
      `state=${state}&status=success&connected_account_id=ca_someone_else`,
    )

    expect(requests.map((r) => `${r.method} ${r.path}`)).toContain('GET /connected_accounts/ca_new')
    expect(requests.some((r) => r.path.includes('ca_someone_else'))).toBe(false)
    const code = link.searchParams.get('code') ?? ''

    // Only the member who started it can claim it.
    const claim = (userId: string) =>
      app.request('/personal-credentials/gmail/complete', {
        method: 'POST',
        headers: as(userId),
        body: JSON.stringify({ state, code }),
      })

    expect((await claim('mallory')).status).toBe(404)
    expect(saved).toHaveLength(0)
    expect((await claim('alice')).status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({
        userId: 'alice',
        provider: 'gmail',
        teamId: TEAM,
        login: 'alice@gmail.test',
        composioAccountId: 'ca_new',
      }),
    ])
    expect(saved[0]).not.toHaveProperty('encryptedAccessToken')
  })

  test('Google Calendar connects through its own toolkit and records the account email', async () => {
    const { state } = (await (await start('google-calendar')).json()) as { state: string }

    expect(requests[0]?.body).toMatchObject({ auth_config_id: 'ac_googlecalendar' })
    expect(authConfigSpy).toHaveBeenLastCalledWith('googlecalendar')
    const code =
      (await callback('google-calendar', `state=${state}&status=success`)).searchParams.get(
        'code',
      ) ?? ''
    const res = await app.request('/personal-credentials/google-calendar/complete', {
      method: 'POST',
      headers: as('alice'),
      body: JSON.stringify({ state, code }),
    })

    expect(res.status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({
        provider: 'google-calendar',
        login: 'alice@gmail.test',
        composioAccountId: 'ca_new',
      }),
    ])
  })

  test('a declined or unfinished connection stages nothing', async () => {
    let { state } = (await (await start('gmail')).json()) as { state: string }

    expect(
      (await callback('gmail', `state=${state}&status=failed`)).searchParams.get('error'),
    ).toBe('access_denied')
    accountStatus = 'INITIATED'
    ;({ state } = (await (await start('gmail')).json()) as { state: string })
    const link = await callback('gmail', `state=${state}&status=success`)

    expect(link.searchParams.get('error')).toBe('composio_not_connected')
    expect(link.searchParams.get('code')).toBeNull()
  })

  test.each([
    { first: 'work@gmail.test', second: 'alice@gmail.test' },
    { first: 'Google account', second: null },
  ])('adding a Gmail connection keeps the existing one ($first)', async ({ first, second }) => {
    const original = { ...connection('alice', 'gmail', 'ca_old'), login: first }

    gmailEmail = second
    saved.push(original)
    const { state } = (await (await start('gmail')).json()) as { state: string }
    const code = (await callback('gmail', `state=${state}&status=success`)).searchParams.get('code')
    const result = await app.request('/personal-credentials/gmail/complete', {
      method: 'POST',
      headers: as('alice'),
      body: JSON.stringify({ state, code }),
    })

    expect(result.status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({ _id: original._id, login: first, composioAccountId: 'ca_old' }),
      expect.objectContaining({ login: second ?? 'Google account', composioAccountId: 'ca_new' }),
    ])
    expect(requests.some((r) => r.method === 'DELETE')).toBe(false)
  })

  test('reconnecting replaces the old Composio connection and deletes it', async () => {
    saved.push(connection('alice', 'gmail', 'ca_old'))
    const { state } = (await (await start('gmail')).json()) as { state: string }
    const code = (await callback('gmail', `state=${state}&status=success`)).searchParams.get('code')

    await app.request('/personal-credentials/gmail/complete', {
      method: 'POST',
      headers: as('alice'),
      body: JSON.stringify({ state, code }),
    })
    await Bun.sleep(0)

    expect(saved).toEqual([expect.objectContaining({ composioAccountId: 'ca_new' })])
    expect(requests.map((r) => `${r.method} ${r.path}`)).toContain(
      'DELETE /connected_accounts/ca_old',
    )
  })

  test('a team with its own Google client keeps using it', async () => {
    teamClient = {
      clientId: 'team.apps.googleusercontent.com',
      encryptedClientSecret: fakeSeal('s'),
    }
    const { authorizeUrl } = (await (await start('gmail')).json()) as { authorizeUrl: string }

    expect(new URL(authorizeUrl).host).toBe('accounts.google.com')
    expect(requests).toHaveLength(0)
  })

  test('without the server key (self-hosted) a team without a client is told to add one', async () => {
    Object.assign(config.byos.composio, noComposio)
    const res = await start('gmail')

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'google_oauth_client_not_configured' })
    expect(requests).toHaveLength(0)
  })

  test('disconnecting deletes the Composio connection, without a Google revoke', async () => {
    saved.push(connection('alice', 'gmail', 'ca_1'), connection('alice', 'google-drive', 'ca_2'))
    const res = await app.request(`/personal-credentials/gmail?teamId=${TEAM}`, {
      method: 'DELETE',
      headers: as('alice'),
    })

    expect(res.status).toBe(204)
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'DELETE /connected_accounts/ca_1',
    ])
    expect(saved).toEqual([expect.objectContaining({ provider: 'google-drive' })])
  })
})

// The conversation's selection, as its document stores it.
let selected: string[] = []

useAgentDb({
  getConversationBySessionId: (async () => ({
    userId: 'owner',
    credentialAccess: { personalCredentialIds: selected },
  })) as never,
})

describe('agents running tools through Composio', () => {
  beforeEach(() => {
    saved.push(connection('owner', 'gmail', 'ca_owner'))
    selected = ['gmail', 'google-drive', 'google-calendar']
  })

  test('nothing runs without the conversation’s selection', async () => {
    selected = ['google-calendar']
    const res = await execute(await turn('owner', true), { tool: 'GMAIL_FETCH_EMAILS' })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_selected' })
    expect(requests).toHaveLength(0)
  })

  test('the token handout points the agent at execute instead of handing out a token', async () => {
    const res = await app.request('/personal-credentials/gmail/token', {
      headers: { Authorization: `Bearer ${await turn('owner', true)}` },
    })

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'personal_credential_via_composio' })
  })

  test('a tool Composio does not know is a 404 for the caller, not a backend 502', async () => {
    const res = await execute(await turn('owner', true), { tool: 'GMAIL_NO_SUCH_TOOL' })

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'composio_request_failed' })
  })

  test('runs a Gmail tool as the session owner, with the server key', async () => {
    const res = await execute(await turn('owner', true), {
      tool: 'GMAIL_FETCH_EMAILS',
      arguments: { query: 'is:unread' },
    })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ successful: true, data: { ok: 1 }, error: null })
    expect(requests.filter((r) => r.path.startsWith('/tools/execute/'))).toEqual([
      {
        method: 'POST',
        path: '/tools/execute/GMAIL_FETCH_EMAILS',
        key: 'composio-key',
        body: {
          connected_account_id: 'ca_owner',
          user_id: `${TEAM}:owner`,
          arguments: { query: 'is:unread' },
          version: 'latest',
        },
      },
    ])
    expect(noted).toEqual([['conv-1', accountKeyOf(saved[0] as never)]])
  })

  test('runs nothing when the account cannot be noted', async () => {
    noteFails = true
    const res = await execute(await turn('owner', true), { tool: 'GMAIL_FETCH_EMAILS' })

    expect(res.status).toBe(500)
    expect(requests.filter((r) => r.path.startsWith('/tools/execute/'))).toEqual([])
  })

  test('an argument the tool does not declare is refused instead of silently dropped', async () => {
    const res = await execute(await turn('owner', true), {
      tool: 'GMAIL_REPLY_TO_THREAD',
      arguments: { thread_id: 't1', recipient_email: 'a@b.test', body: 'hello' },
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'unknown_tool_arguments' })
    expect(requests.some((r) => r.path.startsWith('/tools/execute/'))).toBe(false)
  })

  test('a reply or send without body text is refused, with the right field named', async () => {
    const token = await turn('owner', true)
    const reply = await execute(token, {
      tool: 'GMAIL_REPLY_TO_THREAD',
      arguments: { thread_id: 't1', recipient_email: 'a@b.test' },
    })
    const send = await execute(token, {
      tool: 'GMAIL_SEND_EMAIL',
      arguments: { recipient_email: 'a@b.test', body: '  ' },
    })

    expect(reply.status).toBe(400)
    expect(await reply.json()).toEqual({ code: 'empty_mail_body' })
    expect(send.status).toBe(400)
    expect(requests.some((r) => r.path.startsWith('/tools/execute/'))).toBe(false)
  })

  test('a tool whose declared arguments cannot be fetched is not run', async () => {
    const res = await execute(await turn('owner', true), {
      tool: 'GMAIL_SCHEMA_DOWN',
      arguments: { query: 'x' },
    })

    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ code: 'tool_schema_unavailable' })
    expect(requests.some((r) => r.path.startsWith('/tools/execute/'))).toBe(false)
  })

  test('a reply with message_body runs', async () => {
    const res = await execute(await turn('owner', true), {
      tool: 'GMAIL_REPLY_TO_THREAD',
      arguments: { thread_id: 't1', recipient_email: 'a@b.test', message_body: 'hello' },
    })

    expect(res.status).toBe(200)
  })

  test('a send or reply with an attachment runs without body text', async () => {
    const token = await turn('owner', true)
    const attachment = { name: 'report.pdf', mimetype: 'application/pdf', s3key: 'k1' }
    const send = await execute(token, {
      tool: 'GMAIL_SEND_EMAIL',
      arguments: { to: 'a@b.test', attachment },
    })
    const reply = await execute(token, {
      tool: 'GMAIL_REPLY_TO_THREAD',
      arguments: { thread_id: 't1', recipient_email: 'a@b.test', attachment },
    })

    expect(send.status).toBe(200)
    expect(reply.status).toBe(200)
    expect(requests.filter((r) => r.path.startsWith('/tools/execute/')).map((r) => r.path)).toEqual(
      ['/tools/execute/GMAIL_SEND_EMAIL', '/tools/execute/GMAIL_REPLY_TO_THREAD'],
    )
  })

  test('the same account connected directly leaves execute only the connection named', async () => {
    const kept = connection('owner', 'gmail', 'ca_kept')
    const { composioAccountId: _, ...direct } = connection('owner', 'gmail', 'direct')

    saved.splice(0, saved.length, kept, direct)
    const token = await turn('owner', true)

    expect((await execute(token, { tool: 'GMAIL_FETCH_EMAILS' })).status).toBe(404)
    expect(requests).toHaveLength(0)

    const connectionId = kept._id.toHexString()

    expect((await execute(token, { tool: 'GMAIL_FETCH_EMAILS', connectionId })).status).toBe(200)
  })

  test('another account connected directly never takes part in execute', async () => {
    const { composioAccountId: _, ...direct } = connection('owner', 'gmail', 'direct')

    saved.push({ ...direct, login: 'other@example.com' })

    const res = await execute(await turn('owner', true), { tool: 'GMAIL_FETCH_EMAILS' })

    expect(res.status).toBe(200)
    expect(requests.find((r) => r.method === 'POST')?.body).toMatchObject({
      connected_account_id: 'ca_owner',
    })
  })

  test('runs a Google Calendar tool through the Calendar connection', async () => {
    saved.push(connection('owner', 'google-calendar', 'ca_cal'))
    const res = await execute(await turn('owner', true), { tool: 'GOOGLECALENDAR_EVENTS_LIST' })

    expect(res.status).toBe(200)
    expect(requests.find((r) => r.method === 'POST')).toMatchObject({
      path: '/tools/execute/GOOGLECALENDAR_EVENTS_LIST',
      body: { connected_account_id: 'ca_cal' },
    })
  })

  test('refuses other toolkits, permanent mail deletion and calendar management', async () => {
    const token = await turn('owner', true)

    for (const tool of ['SLACK_SEND_MESSAGE', 'GMAIL_DELETE_MESSAGE', 'gmail_send_email']) {
      const res = await execute(token, { tool })

      expect(res.status).toBe(400)
    }
    expect(requests).toHaveLength(0)
  })

  test('Calendar runs event and read-only discovery/free-busy tools while refusing ACL and calendar mutations', () => {
    for (const tool of [
      'GOOGLECALENDAR_EVENTS_LIST',
      'GOOGLECALENDAR_CREATE_EVENT',
      'GOOGLECALENDAR_PATCH_EVENT',
      'GOOGLECALENDAR_DELETE_EVENT',
      'GOOGLECALENDAR_QUICK_ADD',
      'GOOGLECALENDAR_LIST_CALENDARS',
      'GOOGLECALENDAR_FREE_BUSY_QUERY',
      'GOOGLECALENDAR_FIND_FREE_SLOTS',
      'GOOGLECALENDAR_SETTINGS_LIST',
    ]) {
      expect(composioToolProvider(tool)).toBe('google-calendar')
    }
    for (const tool of [
      'GOOGLECALENDAR_ACL_INSERT',
      'GOOGLECALENDAR_ACL_PATCH',
      'GOOGLECALENDAR_ACL_UPDATE',
      'GOOGLECALENDAR_ACL_DELETE',
      'GOOGLECALENDAR_ACL_LIST',
      'GOOGLECALENDAR_ACL_GET',
      'GOOGLECALENDAR_ACL_WATCH',
      'GOOGLECALENDAR_LIST_ACL_RULES',
      'GOOGLECALENDAR_CREATE_CALENDAR',
      'GOOGLECALENDAR_DUPLICATE_CALENDAR',
      'GOOGLECALENDAR_CALENDARS_UPDATE',
      'GOOGLECALENDAR_PATCH_CALENDAR',
      'GOOGLECALENDAR_CALENDARS_DELETE',
      'GOOGLECALENDAR_CLEAR_CALENDAR',
      'GOOGLECALENDAR_CALENDAR_LIST_INSERT',
      'GOOGLECALENDAR_CALENDAR_LIST_DELETE',
      'GOOGLECALENDAR_EVENTS_WATCH',
    ]) {
      expect(composioToolProvider(tool)).toBeNull()
    }
  })

  test('a teammate’s message, another team, or an unconnected toolkit gets nothing', async () => {
    const teammate = await execute(await turn('teammate', true), { tool: 'GMAIL_FETCH_EMAILS' })

    expect(teammate.status).toBe(403)
    expect(await teammate.json()).toEqual({ code: 'personal_credential_owner_only' })
    expect(
      (await execute(await turn('owner', true, OTHER_TEAM), { tool: 'GMAIL_FETCH_EMAILS' })).status,
    ).toBe(404)
    expect(
      (await execute(await turn('owner', true), { tool: 'GOOGLEDRIVE_FIND_FILE' })).status,
    ).toBe(404)
    // A signed-in session is not a conversation token.
    expect((await execute('not-a-token', { tool: 'GMAIL_FETCH_EMAILS' })).status).toBe(403)
    expect(requests).toHaveLength(0)
  })

  test('a turn acting for a teammate gets nothing, even one not sent as their message', async () => {
    const res = await execute(await turn('teammate', false), { tool: 'GMAIL_FETCH_EMAILS' })

    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'personal_credential_owner_only' })
    expect(requests).toHaveLength(0)
  })
})

const MICROSOFT = ['outlook', 'outlook-calendar', 'onedrive', 'microsoft-teams']

describe('connecting a Microsoft account through Composio', () => {
  test('a non-member is refused before anything is created', async () => {
    const res = await start('outlook', 'outsider')

    expect(res.status).toBe(403)
    expect(pending).toHaveLength(0)
    expect(requests).toHaveLength(0)
  })

  test('a server without the Composio key answers 503', async () => {
    Object.assign(config.byos.composio, noComposio)
    const res = await start('outlook')

    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ code: 'personal_credential_not_configured' })
    expect(requests).toHaveLength(0)
  })

  test('a member gets a Connect Link on the Outlook auth config', async () => {
    const res = await start('outlook-calendar')
    const { state, authorizeUrl } = (await res.json()) as { state: string; authorizeUrl: string }

    expect(res.status).toBe(200)
    expect(authorizeUrl).toBe('https://connect.composio.dev/link/lk_1')
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/connected_accounts/link',
      body: {
        auth_config_id: 'ac_outlook',
        user_id: `${TEAM}:alice`,
        callback_url: `https://api.nuphos.test/personal-credentials/outlook-calendar/callback?state=${state}`,
      },
    })
    expect(pending).toEqual([
      expect.objectContaining({ provider: 'outlook-calendar', teamId: TEAM, userId: 'alice' }),
    ])
  })

  async function connect(provider = 'outlook') {
    const { state } = (await (await start(provider)).json()) as { state: string }
    const code =
      (await callback(provider, `state=${state}&status=success`)).searchParams.get('code') ?? ''
    const res = await app.request(`/personal-credentials/${provider}/complete`, {
      method: 'POST',
      headers: as('alice'),
      body: JSON.stringify({ state, code }),
    })

    await Bun.sleep(0)

    return res
  }

  // Reconnecting replaces the account with the same login.
  const outlookAccount = (id: string) => ({
    ...connection('alice', 'outlook', id),
    login: 'alice@outlook.test',
  })

  // The stand-in's Teams profile answers without an email, so that login is the placeholder.
  test.each([
    { provider: 'outlook', existing: 'work@contoso.test', added: 'alice@outlook.test' },
    { provider: 'microsoft-teams', existing: 'Microsoft account', added: 'Microsoft account' },
  ])('adding a second $provider account keeps the first', async (row) => {
    saved.push({ ...connection('alice', row.provider, 'ca_old'), login: row.existing })

    expect((await connect(row.provider)).status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({ login: row.existing, composioAccountId: 'ca_old' }),
      expect.objectContaining({ login: row.added, composioAccountId: 'ca_new' }),
    ])
    expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(0)
  })

  test('claiming records the mailbox address and keeps only the Composio account id', async () => {
    expect((await connect()).status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({
        userId: 'alice',
        provider: 'outlook',
        teamId: TEAM,
        login: 'alice@outlook.test',
        composioAccountId: 'ca_new',
      }),
    ])
    expect(saved[0]).not.toHaveProperty('encryptedAccessToken')
  })

  test('a OneDrive connection is labelled with the owner of its drive', async () => {
    expect((await connect('onedrive')).status).toBe(200)
    expect(saved).toEqual([
      expect.objectContaining({ provider: 'onedrive', login: 'alice@onedrive.test' }),
    ])
  })

  test('reconnecting the same Composio account keeps it, replacing it deletes the old one', async () => {
    saved.push(outlookAccount('ca_new'))
    await connect()

    expect(saved).toEqual([expect.objectContaining({ composioAccountId: 'ca_new' })])
    expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(0)

    saved.length = 0
    saved.push(outlookAccount('ca_old'))
    await connect()

    expect(saved).toEqual([expect.objectContaining({ composioAccountId: 'ca_new' })])
    expect(requests.filter((r) => r.method === 'DELETE').map((r) => r.path)).toEqual([
      '/connected_accounts/ca_old',
    ])
  })

  test('disconnecting only touches the team it is asked for', async () => {
    saved.push(
      connection('alice', 'outlook', 'ca_here'),
      connection('alice', 'outlook', 'ca_there', OTHER_TEAM),
    )
    const res = await app.request(`/personal-credentials/outlook?teamId=${TEAM}`, {
      method: 'DELETE',
      headers: as('alice'),
    })

    expect(res.status).toBe(204)
    expect(saved).toEqual([expect.objectContaining({ composioAccountId: 'ca_there' })])
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      'DELETE /connected_accounts/ca_here',
    ])
  })
})

describe('agents running Microsoft tools through Composio', () => {
  beforeEach(() => {
    saved.push(connection('owner', 'outlook', 'ca_mail'))
    selected = MICROSOFT
  })

  test('runs an Outlook tool through the session owner’s own Outlook connection', async () => {
    saved.push(connection('someone', 'outlook', 'ca_someone'))
    const res = await execute(await turn('owner', true), {
      tool: 'OUTLOOK_SEND_EMAIL',
      arguments: { subject: 'hi', body: 'hello' },
    })

    expect(res.status).toBe(200)
    expect(requests.filter((r) => r.path.startsWith('/tools/execute/'))).toEqual([
      {
        method: 'POST',
        path: '/tools/execute/OUTLOOK_SEND_EMAIL',
        key: 'composio-key',
        body: {
          connected_account_id: 'ca_mail',
          user_id: `${TEAM}:owner`,
          arguments: { subject: 'hi', body: 'hello' },
          version: 'latest',
        },
      },
    ])
  })

  test('a reply or send without body text is refused for every mail tool, Outlook included', async () => {
    const token = await turn('owner', true)

    for (const [tool, field] of [
      ['OUTLOOK_SEND_EMAIL', 'body'],
      ['OUTLOOK_REPLY_EMAIL', 'comment'],
      ['OUTLOOK_REPLY_ALL', 'comment'],
    ] as const) {
      const res = await execute(token, { tool, arguments: { message_id: 'm1', [field]: ' ' } })

      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ code: 'empty_mail_body' })
    }
    expect(requests.some((r) => r.path.startsWith('/tools/execute/'))).toBe(false)
  })

  test('an Outlook send or reply with an attachment runs without body text', async () => {
    const token = await turn('owner', true)
    const attachment = { name: 'report.pdf', mimetype: 'application/pdf', s3key: 'k1' }

    for (const tool of ['OUTLOOK_SEND_EMAIL', 'OUTLOOK_REPLY_EMAIL', 'OUTLOOK_REPLY_ALL']) {
      const res = await execute(token, { tool, arguments: { message_id: 'm1', attachment } })

      expect(res.status).toBe(200)
    }
    expect(requests.filter((r) => r.path.startsWith('/tools/execute/')).map((r) => r.path)).toEqual(
      [
        '/tools/execute/OUTLOOK_SEND_EMAIL',
        '/tools/execute/OUTLOOK_REPLY_EMAIL',
        '/tools/execute/OUTLOOK_REPLY_ALL',
      ],
    )
  })

  test('a tool of a Microsoft provider the member has not connected is a 404', async () => {
    const token = await turn('owner', true)

    for (const tool of [
      'MICROSOFT_TEAMS_TEAMS_LIST',
      'ONE_DRIVE_ONEDRIVE_FIND_FILE',
      'OUTLOOK_LIST_EVENTS',
    ]) {
      const res = await execute(token, { tool })

      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ code: 'personal_credential_not_connected' })
    }
    expect(requests).toHaveLength(0)
  })

  test('the profile tool is mail-only, so Outlook Calendar alone cannot call it', async () => {
    saved.length = 0
    saved.push(connection('owner', 'outlook-calendar', 'ca_cal'))
    const token = await turn('owner', true)

    expect((await execute(token, { tool: 'OUTLOOK_GET_PROFILE' })).status).toBe(404)
    expect((await execute(token, { tool: 'OUTLOOK_LIST_EVENTS' })).status).toBe(200)
    expect(requests.find((r) => r.path.startsWith('/tools/execute/'))?.body).toMatchObject({
      connected_account_id: 'ca_cal',
    })
  })

  test('permanent deletes and sharing never run', async () => {
    const token = await turn('owner', true)

    for (const tool of [
      'OUTLOOK_DELETE_MESSAGE_PERMANENTLY_FROM_FOLDER',
      'ONE_DRIVE_CREATE_LINK',
    ]) {
      expect((await execute(token, { tool })).status).toBe(400)
    }
    expect(requests).toHaveLength(0)
  })

  test('the token handout points at execute for a connection, and 404s for none', async () => {
    const get = async (provider: string) =>
      app.request(`/personal-credentials/${provider}/token`, {
        headers: { Authorization: `Bearer ${await turn('owner', true)}` },
      })

    expect((await get('outlook')).status).toBe(409)
    expect(await (await get('outlook')).json()).toEqual({
      code: 'personal_credential_via_composio',
    })
    expect((await get('onedrive')).status).toBe(404)
  })
})
