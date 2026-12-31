import { beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { ObjectId } from 'mongodb'

import { previewSessionAccess } from '@/lib/claude-code-preview/credentials-mcp'
import { accountKeyOf } from '@/lib/personal-credentials/account-key'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useByosAccount } from '@/lib/test/doubles/byos-account'
import { useByosSecrets } from '@/lib/test/doubles/byos-secrets'
import { useGithubHttp } from '@/lib/test/doubles/github-http'
import { useIdentity } from '@/lib/test/doubles/identity'
import { useModels } from '@/lib/test/doubles/models'

import { githubInstallationsRoutes } from './github-installations'
import { handOutLinearToken } from './linear-workspaces/graphql'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { EncryptedSecret } from '@/lib/byos/secrets'
import type { LinearWorkspaceBinding, PersonalCredential } from '@/models'

// A real turn start and the real handouts; only storage and GitHub's HTTP API are doubles.
const TEAM = new ObjectId().toHexString()
const INSTALLATION = 7

const row = (userId: string, provider: 'github' | 'linear') =>
  ({
    _id: new ObjectId(),
    userId,
    provider,
    providerUserId: `${userId}-${provider}`,
    login: userId,
    workspaceId: 'workspace-1',
    encryptedAccessToken: { plaintext: `${userId}-${provider}-token` },
    accessTokenExpiresAt: null,
  }) as unknown as PersonalCredential
const rows = ['owner', 'teammate'].flatMap((who) => [row(who, 'github'), row(who, 'linear')])
const keyOf = (userId: string, provider: string) =>
  accountKeyOf(rows.find((doc) => doc.userId === userId && doc.provider === provider)!)

let conversation: {
  sessionId: string
  userId: string
  teamId: string
  credentialAccess: Partial<AgentCredentialAccess>
  personalHeld: { v: 1; accounts: string[] }
}

const plaintext = (envelope: EncryptedSecret) =>
  (envelope as unknown as { plaintext: string }).plaintext

useAgentDb({
  agentConversations: (() => ({
    findOne: () => Promise.resolve(conversation),
    updateOne: (
      _filter: unknown,
      update: { $addToSet: { 'personalHeld.accounts': string | { $each: string[] } } },
    ) => {
      const added = update.$addToSet['personalHeld.accounts']
      const accounts = typeof added === 'string' ? [added] : added.$each

      conversation.personalHeld.accounts = [
        ...new Set([...conversation.personalHeld.accounts, ...accounts]),
      ]

      return Promise.resolve({ matchedCount: 1 })
    },
  })) as never,
  getConversationBySessionId: (() => Promise.resolve(conversation)) as never,
  credentialSource: ((found: unknown) => Promise.resolve(found)) as never,
})
useModels({
  personalCredentials: (() => ({
    find: ({ userId, provider }: { userId: string; provider?: string }) => ({
      toArray: () =>
        Promise.resolve(
          rows.filter((doc) => doc.userId === userId && (!provider || doc.provider === provider)),
        ),
    }),
  })) as never,
})
useByosSecrets({ decryptGithubSecret: plaintext, decryptLinearSecret: plaintext })
useByosAccount({
  findGithubInstallation: () =>
    Promise.resolve({ installationId: INSTALLATION, accountLogin: 'acme' } as never),
})
useGithubHttp({
  githubFetch: () =>
    Promise.resolve(Response.json({ installations: [{ id: INSTALLATION }] })) as never,
})
useIdentity({ getNuphosUserById: () => Promise.resolve(null) })

let actor = ''
const app = new Hono()

app.use('/teams/:teamId/*', async (c, next) => {
  c.set('teamId' as never, c.req.param('teamId'))
  c.set('teamRole' as never, 'EDITOR')
  c.set('userId' as never, actor)
  await next()
})
app.route('/teams/:teamId/github-installations', githubInstallationsRoutes)

/** Starts a turn for this sender's message and returns the turn's Authorization header. */
async function message(sender: string): Promise<string> {
  actor = sender
  const access = await previewSessionAccess('conv-1', TEAM, sender, 'owner', {
    external: true,
    humanTurn: true,
    includeCustomMcp: false,
  })

  return access.mcpServers[0]!.headers[0]!.value
}

const handouts = {
  github: async (authorization: string) => {
    const res = await app.request(
      `/teams/${TEAM}/github-installations/${String(INSTALLATION)}/token`,
      { headers: { Authorization: authorization } },
    )

    return ((await res.json()) as { token: string }).token
  },
  linear: async (authorization: string) =>
    (
      await handOutLinearToken(
        new ObjectId(TEAM),
        { workspaceId: 'workspace-1' } as LinearWorkspaceBinding,
        authorization,
      )
    ).token,
}

beforeEach(() => {
  conversation = {
    sessionId: 'conv-1',
    userId: 'owner',
    teamId: TEAM,
    credentialAccess: {},
    personalHeld: { v: 1, accounts: [] },
  }
})

describe('a teammate sends a message in a shared conversation', () => {
  for (const provider of ['github', 'linear'] as const) {
    for (const [selection, access] of [
      ['everything', {}],
      ['no binding', { githubInstallationIds: [], linearWorkspaceIds: [] }],
    ] as const) {
      test(`their ${provider} account is recorded when it is handed out, and nothing else (the owner selected ${selection})`, async () => {
        conversation.credentialAccess = access as never
        const authorization = await message('teammate')

        expect(conversation.personalHeld.accounts).toEqual([])
        expect(await handouts[provider](authorization)).toBe(`teammate-${provider}-token`)
        expect(conversation.personalHeld.accounts).toEqual([keyOf('teammate', provider)])
      })
    }
  }

  test('the record keeps the accounts of both people', async () => {
    await handouts.github(await message('owner'))
    await handouts.linear(await message('teammate'))

    expect(conversation.personalHeld.accounts).toEqual([
      keyOf('owner', 'github'),
      keyOf('teammate', 'linear'),
    ])
  })
})
