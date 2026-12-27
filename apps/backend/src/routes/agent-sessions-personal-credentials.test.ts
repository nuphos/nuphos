import { describe, expect, test } from 'bun:test'

import { mintPreviewMcpToken } from '@/lib/claude-code-preview/mcp-token'
import { accountKeyOf } from '@/lib/personal-credentials/account-key'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useAgentsIdentity } from '@/lib/test/doubles/agents-identity'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useCredentialOptions } from '@/lib/test/doubles/credential-options'
import { useHeldAccounts } from '@/lib/test/doubles/held-accounts'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'
import { useTokenRevocation } from '@/lib/test/doubles/token-revocation'
import { agentSessions } from '@/routes/agent-sessions'

import type { EncryptedSecret } from '@/lib/byos/secrets'

// get_credential vends a Personal credential's `credentialPath` by dispatching it into
// this router under /:sessionId/teams/:teamId. These tests send that request through
// the real router and the real handout, so a path with no route here (the 404 of
// #6107) fails them. Only the stores and the team-member lookup are doubled.

/** What the handouts noted, as [conversation, account]. */
let noted: [string, string][] = []

useHeldAccounts({
  handOut: async (sessionId, given) => {
    noted.push([sessionId, given.account])

    return given
  },
})
useTokenRevocation({ isTokenRevoked: async () => false, inheritRevocation: async () => false })

type Doc = Record<string, unknown>

const USER = '64b0000000000000000000aa'

const fakeSeal = (plaintext: string) => ({ plaintext }) as unknown as EncryptedSecret
const grant = (userId: string, provider: string, token: string): Doc => ({
  userId,
  provider,
  providerUserId: `${userId}-id`,
  login: `${userId}-${provider}`,
  encryptedAccessToken: fakeSeal(token),
  accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
  createdAt: new Date(),
  updatedAt: new Date(),
})
const saved = [grant('owner', 'github', 'owner-gh'), grant('teammate', 'github', 'teammate-gh')]

const matches = (doc: Doc, filter: Doc) =>
  Object.entries(filter).every(([key, value]) => doc[key] === value)

useModels({
  personalCredentials: () => ({
    findOne: (filter: Doc) => Promise.resolve(saved.find((doc) => matches(doc, filter)) ?? null),
    find: (filter: Doc) => ({
      toArray: () => Promise.resolve(saved.filter((doc) => matches(doc, filter))),
    }),
  }),
})
useByosSecrets({
  decryptGithubSecret: (envelope: EncryptedSecret) => (envelope as never as Doc).plaintext,
})
useIdentity({
  authenticateToken: async (token: string) =>
    token === 'signed-in'
      ? { user: { id: USER, name: 'Owner', email: 'owner@example.com' } }
      : null,
  getNuphosUserById: async () => ({ name: 'Owner', email: 'owner@example.com' }),
  // Membership has its own suite: the owner and the teammate are both members.
  getTeamMembership: async (_userId: string, teamId: string) => ({
    role: 'MEMBER',
    team: { id: teamId, name: 'Acme' },
  }),
})
useAgentsIdentity({
  verifyAgentForActor: async (
    userId: string,
    conversationOwnerUserId: string,
    sessionId: string,
  ) => ({
    userId,
    sessionId,
    conversationOwnerUserId,
  }),
})

// The owner has connected GitHub; every other kind of credential is offered as none.
useCredentialOptions({
  getAgentCredentialOptions: async () =>
    new Proxy<Record<string, unknown>>(
      { personalCredentials: [{ provider: 'github' }] },
      {
        get: (target, key: string) => target[key] ?? [],
      },
    ),
})

let conversation: { userId: string; credentialAccess?: Doc } | null = null

useAgentDb({ getConversationBySessionId: async () => conversation })

const TEAM = '64b000000000000000000001'
const OTHER_TEAM = '64b000000000000000000002'
const selectGithub = () => {
  conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: ['github'] } }
}

const turn = (actor: string, overrides: { sessionId?: string; teamId?: string } = {}) =>
  mintPreviewMcpToken({
    userId: actor,
    conversationOwnerUserId: 'owner',
    sessionId: overrides.sessionId ?? 'conv-1',
    teamId: overrides.teamId ?? TEAM,
    apiOrigin: 'https://backend.test',
    humanTurn: true,
  })

// The path get_credential dispatches for `personal` / `github` (credential-hints.ts).
const vend = (token: string, path = `/conv-1/teams/${TEAM}/personal-credentials/github/token`) =>
  agentSessions.request(path, { headers: { Authorization: `Bearer ${token}` } })

describe('Personal credentials on the agent-session mount', () => {
  test('the owner gets their own token', async () => {
    selectGithub()
    noted = []
    const res = await vend(await turn('owner'))

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ token: 'owner-gh', login: 'owner-github' })
    expect(noted).toEqual([['conv-1', accountKeyOf(saved[0] as never)]])
  })

  test('an All selection stored before the credential was connected still reaches it', async () => {
    conversation = {
      userId: 'owner',
      credentialAccess: { allCredentials: true, personalCredentialIds: [] },
    }
    const res = await vend(await turn('owner'))

    expect(res.status).toBe(200)
  })

  test('a non-owner human participant is refused', async () => {
    selectGithub()
    const res = await vend(await turn('teammate'))

    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: { code: 'personal_credential_owner_only' } })
  })

  test('a provider the conversation did not select is refused', async () => {
    conversation = { userId: 'owner', credentialAccess: { personalCredentialIds: ['linear'] } }
    const res = await vend(await turn('owner'))

    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: { code: 'personal_credential_not_selected' } })
  })

  test('a token for another session or team is refused', async () => {
    selectGithub()
    expect((await vend(await turn('owner', { sessionId: 'conv-2' }))).status).toBe(403)
    expect((await vend(await turn('owner', { teamId: OTHER_TEAM }))).status).toBe(403)
  })
})

test('the conversation path answers which conversation and user it is for', async () => {
  const response = await vend('signed-in', '/conv-1')

  expect(await response.json()).toMatchObject({ sessionId: 'conv-1', userId: USER })
})
