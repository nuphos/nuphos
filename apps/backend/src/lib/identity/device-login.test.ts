import { afterAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type * as dbActual from '@/lib/db'
import type * as identityActual from '@/lib/identity'

// Run with: cd apps/backend && bun test src/lib/identity/device-login.test.ts

type Doc = Record<string, unknown>

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (expected && typeof expected === 'object' && '$exists' in (expected as Doc)) {
      return (doc[key] !== undefined) === (expected as { $exists: boolean }).$exists
    }
    if (expected && typeof expected === 'object' && '$gt' in (expected as Doc)) {
      const value = doc[key]

      return value instanceof Date && value.getTime() > (expected as { $gt: Date }).$gt.getTime()
    }
    const value = doc[key]

    return value && typeof value === 'object' && 'equals' in value
      ? (value as { equals: (o: unknown) => boolean }).equals(expected)
      : value === expected
  })
}

class FakeCollection {
  docs: Doc[] = []

  async insertOne(doc: Doc) {
    if (this.docs.some((d) => d.userCodeHash && d.userCodeHash === doc.userCodeHash)) {
      throw Object.assign(new Error('dup'), { code: 11000 })
    }
    this.docs.push({ ...doc })

    return { insertedId: doc._id }
  }
  async findOne(filter: Doc) {
    return this.docs.find((d) => matches(d, filter)) ?? null
  }
  find(filter: Doc) {
    const hits = this.docs.filter((d) => matches(d, filter))
    const cursor = { sort: () => cursor, limit: () => cursor, toArray: async () => hits }

    return cursor
  }
  async findOneAndUpdate(
    filter: Doc,
    update: { $set?: Doc; $unset?: Doc },
    opts?: { returnDocument?: string },
  ) {
    const hit = this.docs.find((d) => matches(d, filter))

    if (!hit) return null
    const before = { ...hit }

    Object.assign(hit, update.$set)
    for (const key of Object.keys(update.$unset ?? {})) delete hit[key]

    return opts?.returnDocument === 'before' ? before : hit
  }
  async updateOne(filter: Doc, update: { $set: Doc }) {
    const hit = this.docs.find((d) => matches(d, filter))

    if (hit) Object.assign(hit, update.$set)

    return { matchedCount: hit ? 1 : 0 }
  }
  async updateMany(filter: Doc, update: { $set: Doc }) {
    const hits = this.docs.filter((d) => matches(d, filter))

    for (const hit of hits) Object.assign(hit, update.$set)

    return { modifiedCount: hits.length }
  }
  async findOneAndDelete(filter: Doc) {
    const hit = this.docs.find((d) => matches(d, filter))

    if (!hit) return null
    this.docs = this.docs.filter((d) => d !== hit)

    return hit
  }
  async deleteOne(filter: Doc) {
    const hit = this.docs.find((d) => matches(d, filter))

    if (hit) this.docs = this.docs.filter((d) => d !== hit)

    return { deletedCount: hit ? 1 : 0 }
  }
  async deleteMany() {
    return { deletedCount: 0 }
  }
  async createIndex() {
    return ''
  }
}

const collections = new Map<string, FakeCollection>()
const collection = (name: string) => {
  let existing = collections.get(name)

  if (!existing) {
    existing = new FakeCollection()
    collections.set(name, existing)
  }

  return existing
}

const USER = {
  id: '507f1f77bcf86cd799439011',
  email: 'yuanlin@example.com',
  name: 'Yuanlin',
  username: 'yuanlin',
  avatarURL: '',
  language: 'en-US',
  createdAt: '2026-01-01T00:00:00.000Z',
}
const TEAM = '69e989027ab63e8d6a0ffcb6'
const OTHER_TEAM = '69e989027ab63e8d6a0ffcb7'

useDb({ db: () => ({ collection }) })
useIdentity({
  getNuphosUserById: async (id: string) => (id === USER.id ? USER : null),
  getNuphosUserForCredential: async (id: string) => (id === USER.id ? USER : null),
  getTeamMembership: async (_userId: string, teamId: string) =>
    teamId === TEAM ? { role: 'EDITOR' } : null,
  // A signed-in session, which alone may mint tokens.
  authenticateToken: async (token: string) =>
    (token === 'session' ? { user: USER, sessionId: 's1' } : null) as never,
})

const {
  decideDeviceLogin,
  findPendingDeviceLogin,
  normalizeUserCode,
  pollDeviceLogin,
  startDeviceLogin,
} = await import('@/lib/identity/device-login')
const {
  authenticateCliToken,
  backfillPersonalTokenExpiry,
  listCliTokens,
  mintCliToken,
  revokeCliToken,
  updateAgentProfile,
} = await import('@/lib/identity/cli-tokens')
const { cliTokenDenied } = await import('@/lib/identity/cli-token-access')
const { createCliAuthRoutes } = await import('@/routes/cli-auth')
const { errorHandler } = await import('@/lib/errors')
const { Hono } = await import('hono')

let now = new Date('2026-10-21T00:00:00Z')
const advance = (sec: number) => {
  now = new Date(now.getTime() + sec * 1000)
  setSystemTime(now)
}

beforeEach(() => {
  for (const c of collections.values()) c.docs = []
  now = new Date('2026-10-21T00:00:00Z')
  setSystemTime(now)
})

// The clock is process-wide: left frozen, every later suite's timers stall.
afterAll(() => setSystemTime())

describe('device login', () => {
  test('approved as an agent: one poll gets a working agent token, then the request is gone', async () => {
    const started = await startDeviceLogin({ clientName: 'grok-box', requesterIp: '203.0.113.7' })

    expect(started.userCode).toMatch(/^[B-Z]{4}-[B-Z]{4}$/)
    expect(await pollDeviceLogin(started.deviceCode)).toEqual({ status: 'pending' })

    // Typed with other case and spacing on the approval page.
    const typed = started.userCode.toLowerCase().replace('-', ' ')

    expect(await findPendingDeviceLogin(typed)).toMatchObject({
      clientName: 'grok-box',
      requesterIp: '203.0.113.7',
    })
    await decideDeviceLogin(typed, USER, { decision: 'agent', name: 'Grok Bot', teamId: TEAM })

    advance(5)
    const result = await pollDeviceLogin(started.deviceCode)

    if (result.status !== 'approved') throw new Error(result.status)
    expect(result.token.startsWith('nup_')).toBe(true)
    expect(result.cliToken).toMatchObject({ kind: 'agent', name: 'Grok Bot', teamId: TEAM })

    const auth = await authenticateCliToken(result.token)

    expect(auth?.user.id).toBe(USER.id)
    expect(auth?.cliToken.kind).toBe('agent')

    advance(5)
    expect(await pollDeviceLogin(started.deviceCode)).toEqual({ status: 'expired' })
    // The code cannot be approved twice either.
    await expect(decideDeviceLogin(typed, USER, { decision: 'personal' })).rejects.toThrow()
  })

  test('approved as me: a personal token named after the machine', async () => {
    const started = await startDeviceLogin({ clientName: 'laptop' })

    await decideDeviceLogin(started.userCode, USER, { decision: 'personal' })
    const result = await pollDeviceLogin(started.deviceCode)

    if (result.status !== 'approved') throw new Error(result.status)
    expect(result.cliToken).toMatchObject({ kind: 'personal', name: 'laptop' })
    expect(result.cliToken.expiresAt).toBe(
      new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000).toISOString(),
    )
    expect(result.cliToken.teamId).toBeUndefined()
  })

  test('polling faster than the interval is slow_down', async () => {
    const started = await startDeviceLogin({})

    expect(await pollDeviceLogin(started.deviceCode)).toEqual({ status: 'pending' })
    advance(1)
    expect(await pollDeviceLogin(started.deviceCode)).toEqual({ status: 'slow_down' })
  })

  test('denied, expired, unknown and malformed codes', async () => {
    const started = await startDeviceLogin({})

    await decideDeviceLogin(started.userCode, USER, { decision: 'deny' })
    expect(await pollDeviceLogin(started.deviceCode)).toEqual({ status: 'denied' })

    const late = await startDeviceLogin({})

    advance(601)
    expect(await pollDeviceLogin(late.deviceCode)).toEqual({ status: 'expired' })
    expect(await findPendingDeviceLogin(late.userCode)).toBeNull()
    expect(await pollDeviceLogin('nope')).toEqual({ status: 'expired' })
    expect(normalizeUserCode('ABC')).toBeNull()
  })

  test('an agent token only for a team the approver belongs to', async () => {
    const started = await startDeviceLogin({})

    await expect(
      decideDeviceLogin(started.userCode, USER, {
        decision: 'agent',
        name: 'x',
        teamId: OTHER_TEAM,
      }),
    ).rejects.toThrow('not a member')
  })

  test('tokens are listed and revoked by their owner only', async () => {
    const started = await startDeviceLogin({ clientName: 'box' })

    await decideDeviceLogin(started.userCode, USER, { decision: 'personal' })
    const result = await pollDeviceLogin(started.deviceCode)

    if (result.status !== 'approved') throw new Error(result.status)
    const [listed] = await listCliTokens(USER.id)

    expect(listed).toMatchObject({ id: result.cliToken.id, kind: 'personal', name: 'box' })
    expect(await revokeCliToken('507f1f77bcf86cd799439099', listed!.id)).toBe(false)
    expect(await revokeCliToken(USER.id, listed!.id)).toBe(true)
    expect(await authenticateCliToken(result.token)).toBeNull()
  })
})

describe('how long a token lasts', () => {
  const DAY = 24 * 60 * 60

  test('a personal token lapses after 90 days unused, and each use pushes that out', async () => {
    const { token } = await mintCliToken({ kind: 'personal', userId: USER.id, name: 'laptop' })

    advance(80 * DAY)
    expect(await authenticateCliToken(token)).not.toBeNull()
    advance(80 * DAY)
    expect(await authenticateCliToken(token)).not.toBeNull()
    advance(91 * DAY)
    expect(await authenticateCliToken(token)).toBeNull()
  })

  test('checking a personal token that holds a tunnel open does not push its expiry out', async () => {
    const { token } = await mintCliToken({ kind: 'personal', userId: USER.id, name: 'laptop' })

    advance(80 * DAY)
    expect(await authenticateCliToken(token, false)).not.toBeNull()
    advance(11 * DAY)
    expect(await authenticateCliToken(token)).toBeNull()
  })

  test('an agent token lasts until it is revoked', async () => {
    const { token } = await mintCliToken({
      kind: 'agent',
      userId: USER.id,
      teamId: TEAM,
      name: 'bot',
    })

    advance(400 * DAY)
    expect(await authenticateCliToken(token)).not.toBeNull()
  })

  test('personal tokens made before expiry existed get 90 days from deploy', async () => {
    const { token } = await mintCliToken({ kind: 'personal', userId: USER.id, name: 'old' })
    const { token: bot } = await mintCliToken({
      kind: 'agent',
      userId: USER.id,
      teamId: TEAM,
      name: 'bot',
    })

    for (const doc of collection('cli_tokens').docs) delete doc.expiresAt
    expect(await backfillPersonalTokenExpiry()).toBe(1)
    expect(await backfillPersonalTokenExpiry()).toBe(0)
    advance(89 * DAY)
    expect(await authenticateCliToken(token)).not.toBeNull()
    advance(91 * DAY)
    expect(await authenticateCliToken(token)).toBeNull()
    expect(await authenticateCliToken(bot)).not.toBeNull()
  })
})

describe('what each token kind may call', () => {
  const agent = { kind: 'agent' as const }
  const personal = { kind: 'personal' as const }
  const run = { kind: 'run' as const }

  test('neither kind mints agent tokens or approves device codes', () => {
    for (const kind of [agent, personal]) {
      expect(cliTokenDenied(kind, 'POST', '/auth/cli-tokens')).not.toBeNull()
      expect(cliTokenDenied(kind, 'GET', '/auth/device/approve')).not.toBeNull()
      expect(cliTokenDenied(kind, 'POST', '/auth/device/approve')).not.toBeNull()
      // A join token redeems into a device credential that survives revoking this one.
      expect(cliTokenDenied(kind, 'POST', '/agent/devices/join-tokens')).not.toBeNull()
    }
  })

  test('a personal token posts in a channel; an agent token or agent run cannot', () => {
    expect(cliTokenDenied(personal, 'POST', '/agent/conversations/c1/channel-messages')).toBeNull()
    expect(cliTokenDenied(personal, 'GET', '/agent/conversations/c1')).toBeNull()
    for (const kind of [agent, run]) {
      expect(
        cliTokenDenied(kind, 'POST', '/agent/conversations/c1/channel-messages'),
      ).not.toBeNull()
      expect(cliTokenDenied(kind, 'GET', '/agent/conversations/c1')).toBeNull()
    }
  })

  test('a personal token lists and revokes its own', () => {
    expect(cliTokenDenied(personal, 'GET', '/auth/cli-tokens')).toBeNull()
    expect(cliTokenDenied(personal, 'DELETE', '/auth/cli-tokens/abc')).toBeNull()
  })

  test('no CLI token sees or ends sign-in sessions or connected AI tools', () => {
    for (const token of [personal, agent]) {
      expect(cliTokenDenied(token, 'GET', '/auth/sessions')).not.toBeNull()
      expect(cliTokenDenied(token, 'DELETE', '/auth/sessions/current')).not.toBeNull()
      expect(cliTokenDenied(token, 'GET', '/auth/mcp-connections')).not.toBeNull()
      expect(cliTokenDenied(token, 'DELETE', '/auth/mcp-connections/mcp_1')).not.toBeNull()
    }
  })

  test('a bot or task stays off the account, tokens, computers, agents, membership and billing', () => {
    for (const [method, path] of [
      ['GET', '/auth/cli-tokens'],
      ['DELETE', '/auth/cli-tokens/abc'],
      ['POST', '/auth/account-deletion'],
      ['PATCH', '/auth/me'],
      ['PUT', '/auth/me/avatar'],
      ['POST', '/push/devices'],
      ['POST', '/invitations/x/accept'],
      ['POST', '/personal-credentials/github'],
      ['POST', '/teams'],
      ['DELETE', `/teams/${TEAM}`],
      ['PATCH', `/teams/${TEAM}/members/u1`],
      ['POST', `/teams/${TEAM}/invitations`],
      ['POST', `/teams/${TEAM}/leave`],
      ['GET', `/teams/${TEAM}/billing/usage`],
      ['POST', `/teams/${TEAM}/transfer-ownership`],
      ['GET', '/agent/devices'],
      ['PUT', '/agent/devices'],
      ['POST', '/agent/devices/join-tokens'],
      ['DELETE', '/agent/devices/d1'],
      ['DELETE', '/agent/devices/d1/credential'],
      ['POST', '/agent/devices'],
      ['POST', '/agent/devices/boxes'],
      ['POST', '/agent/devices/d1/agents'],
      ['DELETE', '/agent/devices/d1/agents/a1'],
      ['PUT', '/agent/devices/d1/share'],
      ['POST', `/teams/${TEAM}/computers/d1/app-update`],
      ['PUT', `/teams/${TEAM}/agent-runtime`],
      ['PUT', `/teams/${TEAM}/agent-memory`],
      ['GET', '/agent/memories'],
      ['GET', '/agent/memories/m1'],
      ['PUT', `/teams/${TEAM}/instructions/scopes/team`],
      ['PUT', `/teams/${TEAM}/instructions/scopes/personal`],
      ['POST', `/teams/${TEAM}/agent-runtimes`],
      ['POST', `/teams/${TEAM}/agent-runtimes/external`],
      ['POST', `/teams/${TEAM}/agent-runtimes/pair`],
      ['PATCH', `/teams/${TEAM}/agent-runtimes/r1`],
      ['DELETE', `/teams/${TEAM}/agent-runtimes/r1`],
      ['POST', `/teams/${TEAM}/agent-runtimes/r1/update`],
      ['POST', `/teams/${TEAM}/claude-code-runtimes`],
      ['PATCH', `/teams/${TEAM}/claude-code-runtimes/r1`],
      ['PUT', `/teams/${TEAM}/claude-code-runtimes/r1/keys`],
      ['DELETE', `/teams/${TEAM}/claude-code-runtimes/r1`],
      ['POST', `/teams/${TEAM}/codex-runtimes`],
      ['PUT', `/teams/${TEAM}/codex-runtimes/r1/keys`],
      ['DELETE', `/teams/${TEAM}/codex-runtimes/r1`],
      ['POST', `/teams/${TEAM}/agent-runtimes/r1/some-new-write`],
      ['PUT', `/teams/${TEAM}/runtime-fallbacks/r1`],
      ['POST', '/agent/conversations/c1/decisions/q1/answer'],
      ['POST', '/agent/conversations/c1/decisions/q1/resolve'],
      ['POST', '/agent/conversations/c1/tool-approvals/t1'],
      ['PUT', '/agent/auto-mode/bypass'],
    ]) {
      for (const kind of [agent, run]) {
        expect([kind.kind, method, path, cliTokenDenied(kind, method!, path!)]).not.toEqual([
          kind.kind,
          method,
          path,
          null,
        ])
      }
    }
  })

  test('only a person or a personal token answers or snoozes a question card', () => {
    for (const action of ['answer', 'resolve', 'snooze']) {
      const path = `/agent/conversations/c1/decisions/q1/${action}`

      expect(cliTokenDenied(personal, 'POST', path)).toBeNull()
      expect(cliTokenDenied(agent, 'POST', path)).not.toBeNull()
      expect(cliTokenDenied(run, 'POST', path)).not.toBeNull()
    }
  })

  test('only a person or a personal token approves a tool call or changes Full Access', () => {
    expect(cliTokenDenied(personal, 'POST', '/agent/conversations/c1/tool-approvals/t1')).toBeNull()
    expect(cliTokenDenied(personal, 'PUT', '/agent/auto-mode/bypass')).toBeNull()
    // Reading the mode stays open to them all.
    expect(cliTokenDenied(run, 'GET', '/agent/auto-mode/bypass')).toBeNull()
    expect(cliTokenDenied(agent, 'GET', '/agent/auto-mode/bypass')).toBeNull()
  })

  test('only a person or a personal token hands a browser back', () => {
    const handBack = '/agent/conversations/c1/browser/hand-back'

    expect(cliTokenDenied(personal, 'POST', handBack)).toBeNull()
    expect(cliTokenDenied(agent, 'POST', handBack)).not.toBeNull()
    expect(cliTokenDenied(run, 'POST', handBack)).not.toBeNull()
  })

  test('a task reacts as itself with message_react, not through the reactions route', () => {
    const reaction = '/agent/conversations/c1/messages/m1/reactions/%F0%9F%91%8D'

    for (const method of ['PUT', 'DELETE']) {
      expect(cliTokenDenied(run, method, reaction)).not.toBeNull()
      expect(cliTokenDenied(agent, method, reaction)).toBeNull()
      expect(cliTokenDenied(personal, method, reaction)).toBeNull()
    }
  })

  const teamAccess: [string, string][] = [
    ['GET', `/teams/${TEAM}/agent-runtimes/r1/login`],
    ['POST', `/teams/${TEAM}/agent-runtimes/r1/login`],
    ['POST', `/teams/${TEAM}/agent-runtimes/r1/login/code`],
    ['DELETE', `/teams/${TEAM}/agent-runtimes/r1/login`],
    ['POST', `/teams/${TEAM}/claude-code-runtimes/r1/login`],
    ['POST', `/teams/${TEAM}/codex-runtimes/r1/login`],
    ['GET', `/teams/${TEAM}/runtime-terminal/s1`],
    ['GET', `/teams/${TEAM}/runtime-desktop/s1`],
    ['POST', `/teams/${TEAM}/runtime-desktop/s1`],
    ['GET', `/teams/${TEAM}/runtime-desktop/runtimes/r1`],
    ['POST', `/teams/${TEAM}/runtime-desktop/runtimes/r1`],
    ['GET', `/teams/${TEAM}/browser-tabs/s1`],
    ['POST', `/teams/${TEAM}/browser-tabs/s1`],
    ['DELETE', `/teams/${TEAM}/browser-tabs/s1/t1`],
    ['POST', `/teams/${TEAM}/browser-tabs/s1/t1/focus`],
    ['POST', `/teams/${TEAM}/encryption`],
    ['POST', `/teams/${TEAM}/vault/team-key/recipients`],
    ['DELETE', `/teams/${TEAM}/vault/team-key/recipients/x1`],
    ['POST', `/teams/${TEAM}/vault/team-key/recipients/x1/approve`],
    ['PUT', `/teams/${TEAM}/vault/team-key/recovery`],
    ['POST', `/teams/${TEAM}/vault/team-key/recovery/verify`],
    ['POST', `/teams/${TEAM}/vault/team-key/versions`],
  ]

  test('runtime sign-in and screens, browser tabs and team encryption take a person or a personal token', async () => {
    const { requireAuth } = await import('@/middleware/auth')
    const app = new Hono()

    app.onError(errorHandler)
    app.all('/teams/:teamId/*', requireAuth, (c) => c.json({ ok: true }))
    const mint = async (kind: 'agent' | 'personal') =>
      (await mintCliToken({ kind, userId: USER.id, teamId: TEAM, name: kind })).token
    const [bot, own] = [await mint('agent'), await mint('personal')]
    const status = async (token: string, method: string, path: string) =>
      (await app.request(path, { method, headers: { authorization: `Bearer ${token}` } })).status

    for (const [method, path] of teamAccess) {
      expect([method, path, await status(bot, method, path)]).toEqual([method, path, 403])
      expect([method, path, await status(own, method, path)]).toEqual([method, path, 200])
      expect(cliTokenDenied(run, method, path)).not.toBeNull()
    }
    // Reading the team key stays open.
    expect(await status(bot, 'GET', `/teams/${TEAM}/vault/team-key`)).toBe(200)
    expect(await status(bot, 'GET', `/teams/${TEAM}/vault/team-key/recovery`)).toBe(200)
  })

  test('a bot or task does the work its user can', () => {
    for (const [method, path] of [
      ['GET', '/auth/me'],
      ['POST', '/agent/chat'],
      ['GET', '/agent/conversations'],
      ['GET', `/teams/${TEAM}`],
      ['GET', `/teams/${TEAM}/members`],
      ['GET', `/teams/${TEAM}/agent-runtimes`],
      ['GET', `/teams/${TEAM}/agent-runtimes/r1/status`],
      ['GET', `/teams/${TEAM}/agent-runtimes/r1/files`],
      ['POST', `/teams/${TEAM}/agent-runtimes/r1/files/transfer`],
      ['DELETE', `/teams/${TEAM}/agent-runtimes/r1/sign-in-requests`],
      ['GET', `/teams/${TEAM}/runtime-fallbacks`],
      ['POST', `/teams/${TEAM}/agent-runtimes/r1/sign-in-requests`],
      ['GET', `/teams/${TEAM}/claude-code-runtimes`],
      ['POST', `/teams/${TEAM}/agent-triggers`],
      ['GET', `/teams/${TEAM}/personal-credentials/linear/token`],
      ['POST', `/agent-sessions/s1/teams/${TEAM}/file-transfers`],
    ]) {
      for (const kind of [agent, run]) {
        expect([kind.kind, method, path, cliTokenDenied(kind, method!, path!)]).toEqual([
          kind.kind,
          method,
          path,
          null,
        ])
      }
    }
  })

  test('a personal token still manages computers and agents', () => {
    expect(cliTokenDenied(personal, 'PUT', '/agent/devices/d1/share')).toBeNull()
    expect(cliTokenDenied(personal, 'POST', `/teams/${TEAM}/agent-runtimes/pair`)).toBeNull()
  })

  test('a bot or task leaves credential selection, Bot imports and vault changes to its person', () => {
    for (const [method, path] of [
      ['PATCH', '/agent/conversations/c1/credentials'],
      ['POST', '/agent/bot-imports/preview'],
      ['POST', '/agent/bot-imports/b1/apply'],
      ['POST', '/vault/devices'],
      ['POST', '/vault/devices/d1/approve'],
      ['PUT', '/vault/devices/d1/computer'],
      ['DELETE', '/vault/devices/d1'],
      ['PUT', '/vault/items/github-token'],
      ['DELETE', '/vault/items/github-token'],
    ]) {
      for (const kind of [agent, run]) {
        expect([kind.kind, method, path, cliTokenDenied(kind, method!, path!)]).not.toEqual([
          kind.kind,
          method,
          path,
          null,
        ])
      }
      expect([method, path, cliTokenDenied(personal, method!, path!)]).toEqual([method, path, null])
    }
    // Reading stays open: a task still reads what its person keeps for it.
    for (const [method, path] of [
      ['GET', '/vault/devices'],
      ['GET', '/vault/items'],
      ['GET', '/vault/items/github-token'],
      ['GET', '/vault/computer/items/github-token'],
      ['GET', '/vault/computers/d1/items'],
      ['GET', '/agent/bot-imports/b1'],
      ['GET', '/agent/bot-imports/export-skill'],
      ['GET', '/agent/bot-imports/orca-export-skill'],
    ]) {
      for (const kind of [agent, run]) {
        expect([kind.kind, method, path, cliTokenDenied(kind, method!, path!)]).toEqual([
          kind.kind,
          method,
          path,
          null,
        ])
      }
    }
  })
})

describe('an agent edits its own profile, and nothing else', () => {
  const app = new Hono()

  app.route(
    '/auth',
    createCliAuthRoutes(async () => true),
  )
  app.onError(errorHandler)

  const call = (token: string, method: string, path: string, body?: unknown) =>
    app.request(`/auth${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  async function mintAll() {
    const self = await mintCliToken({
      kind: 'agent',
      userId: USER.id,
      teamId: TEAM,
      name: 'Grok Bot',
    })
    const sibling = await mintCliToken({
      kind: 'agent',
      userId: USER.id,
      teamId: TEAM,
      name: 'Other Bot',
    })
    const personal = await mintCliToken({ kind: 'personal', userId: USER.id, name: 'laptop' })
    const stranger = await mintCliToken({
      kind: 'agent',
      userId: '507f1f77bcf86cd799439099',
      teamId: TEAM,
      name: 'Stranger Bot',
    })

    return { self, sibling, personal, stranger }
  }

  // `lastUsedAt` is the sign-in bookkeeping every authenticated call writes.
  const profile = (docs: Doc[]) => JSON.stringify(docs.map(({ lastUsedAt: _, ...doc }) => doc))
  const snapshot = () => profile(collection('cli_tokens').docs)

  test('renames only the calling token; extra fields in the body are ignored', async () => {
    const { self } = await mintAll()
    const others = () =>
      profile(
        collection('cli_tokens').docs.filter(
          (d) => !(d._id as { equals: (id: string) => boolean }).equals(self.principal.id),
        ),
      )
    const before = others()

    const res = await call(self.token, 'PATCH', '/agent-profile', {
      name: 'Grok 2',
      userId: '507f1f77bcf86cd799439099',
      teamId: OTHER_TEAM,
      kind: 'personal',
      avatarUrl: 'https://lh3.googleusercontent.com/x',
    })

    expect(res.status).toBe(200)
    expect(((await res.json()) as { cliToken: unknown }).cliToken).toEqual({
      id: self.principal.id,
      kind: 'agent',
      name: 'Grok 2',
      teamId: TEAM,
    })
    expect(others()).toBe(before)
    // The owner's account is never written.
    expect(collection('users').docs).toEqual([])
  })

  test('another token cannot be targeted, by path or by kind', async () => {
    const { self, sibling, personal } = await mintAll()
    const before = snapshot()

    for (const path of [
      `/cli-tokens/${sibling.principal.id}/avatar`,
      `/cli-tokens/${self.principal.id}/avatar`,
    ]) {
      expect((await call(self.token, 'DELETE', path)).status).toBe(403)
      expect((await call(self.token, 'PUT', path)).status).toBe(403)
    }
    // A personal sign-in is the user, not an agent: it has no agent profile.
    expect((await call(personal.token, 'PATCH', '/agent-profile', { name: 'x' })).status).toBe(403)
    expect(snapshot()).toBe(before)
  })

  test("the owner path reaches only the owner's own agent tokens", async () => {
    const { self, personal, stranger } = await mintAll()
    const before = snapshot()

    await expect(
      updateAgentProfile(USER.id, stranger.principal.id, { name: 'x' }),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      updateAgentProfile(USER.id, personal.principal.id, { name: 'x' }),
    ).rejects.toMatchObject({ status: 404 })
    await expect(
      updateAgentProfile('507f1f77bcf86cd799439099', self.principal.id, { avatar: null }),
    ).rejects.toMatchObject({ status: 404 })
    await expect(updateAgentProfile(USER.id, 'not-an-id', { name: 'x' })).rejects.toMatchObject({
      status: 404,
    })
    expect(snapshot()).toBe(before)
  })

  test('removing a token’s picture keeps the token; deleting the token ends it', async () => {
    const minted = await mintCliToken({
      kind: 'agent',
      userId: USER.id,
      teamId: TEAM,
      name: 'Grok Bot',
      avatarUrl: 'https://lh3.googleusercontent.com/x',
    })
    const path = `/cli-tokens/${minted.principal.id}`

    expect(minted.principal.avatarUrl).toBeDefined()
    const cleared = await call('session', 'DELETE', `${path}/avatar`)

    expect(cleared.status).toBe(200)
    expect(await cleared.json()).toEqual({
      cliToken: { id: minted.principal.id, kind: 'agent', name: 'Grok Bot', teamId: TEAM },
    })
    expect(await authenticateCliToken(minted.token)).not.toBeNull()

    const deleted = await call('session', 'DELETE', path)

    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ ok: true })
    expect(await authenticateCliToken(minted.token)).toBeNull()
  })

  test('reading a sign-in request leaves it waiting; only posting a decision settles it', async () => {
    const started = await startDeviceLogin({ clientName: 'laptop', requesterIp: '203.0.113.7' })
    const read = await call('session', 'GET', `/device/approve?userCode=${started.userCode}`)

    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ clientName: 'laptop' })
    expect(await pollDeviceLogin(started.deviceCode)).toMatchObject({ status: 'pending' })

    const decided = await call('session', 'POST', '/device/approve', {
      userCode: started.userCode,
      decision: 'personal',
    })

    expect(decided.status).toBe(200)
    expect(await decided.json()).toEqual({ ok: true })
    advance(10)
    expect(await pollDeviceLogin(started.deviceCode)).toMatchObject({ status: 'approved' })
  })

  test('the new name is what the next message is attributed to', async () => {
    const { self } = await mintAll()

    await call(self.token, 'PATCH', '/agent-profile', { name: 'Grok 2' })
    expect((await authenticateCliToken(self.token))?.cliToken.name).toBe('Grok 2')
  })
})

describe("a Bot's token", () => {
  const bot = { kind: 'agent' as const, botSessionId: 'bot-1' }

  test('reads and posts in a channel, and calls nothing else', () => {
    for (const method of ['GET', 'POST'])
      expect(cliTokenDenied(bot, method, '/agent/conversations/c1/channel-messages')).toBeNull()
    for (const [method, path] of [
      ['DELETE', '/agent/conversations/c1/channel-messages'],
      ['GET', '/agent/conversations/c1'],
      ['GET', '/agent/conversations'],
      ['POST', '/agent/chat'],
      ['POST', '/agent/conversations/c1/agents'],
      ['GET', `/teams/${TEAM}/credentials`],
      ['PATCH', '/auth/agent-profile'],
      ['GET', '/auth/cli-tokens'],
      ['GET', '/auth/me'],
    ] as const)
      expect(cliTokenDenied(bot, method, path)).not.toBeNull()
  })

  const app = new Hono()

  app.route(
    '/auth',
    createCliAuthRoutes(async () => true),
  )
  app.onError(errorHandler)

  const mint = (body: Record<string, unknown>) =>
    app.request('/auth/cli-tokens', {
      method: 'POST',
      headers: { Authorization: 'Bearer session', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Mac script', teamId: TEAM, ...body }),
    })
  const seedBot = (sessionId: string, extra: Doc = {}) =>
    collection('agent_conversations').insertOne({
      sessionId,
      userId: USER.id,
      teamId: TEAM,
      avatar: '07-ada',
      ...extra,
    })

  test("is minted by the Bot's owner, bound to it, and ends when revoked", async () => {
    await seedBot('bot-1')
    const res = await mint({ botSessionId: 'bot-1' })
    const { token, cliToken } = (await res.json()) as {
      token: string
      cliToken: { id: string; botSessionId?: string }
    }

    expect(res.status).toBe(201)
    expect(cliToken).toMatchObject({ kind: 'agent', teamId: TEAM, botSessionId: 'bot-1' })
    expect((await authenticateCliToken(token))?.cliToken.botSessionId).toBe('bot-1')
    expect(await revokeCliToken(USER.id, cliToken.id)).toBe(true)
    expect(await authenticateCliToken(token)).toBeNull()
  })

  test("binds only to the caller's own live Bot in that team", async () => {
    await seedBot('theirs', { userId: '507f1f77bcf86cd799439099' })
    await seedBot('archived', { archivedAt: new Date() })
    await seedBot('task', { avatar: undefined })
    await seedBot('elsewhere', { teamId: OTHER_TEAM })
    await seedBot('chat', { kind: 'channel' })
    for (const botSessionId of ['missing', 'theirs', 'archived', 'task', 'elsewhere', 'chat'])
      expect((await mint({ botSessionId })).status).toBe(404)
    expect(collection('cli_tokens').docs).toEqual([])
  })
})
