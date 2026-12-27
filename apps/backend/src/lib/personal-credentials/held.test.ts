import { beforeEach, describe, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useModels } from '@/lib/test/doubles/models'

import { accountKeyOf } from './account-key'
import { noteHeld, noteUsableAccounts } from './held'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { PersonalCredential } from '@/models'

type Conversation = {
  sessionId: string
  userId: string
  teamId: string
  credentialAccess?: Partial<AgentCredentialAccess>
  personalHeld?: { v: 1; accounts: string[] }
}
type RecordUpdate = { $addToSet: { 'personalHeld.accounts': { $each: string[] } } }

let conversation: Conversation
let rows: PersonalCredential[]
let reads: number

const matching = ({ sessionId }: { sessionId: string }) =>
  conversation.sessionId === sessionId && conversation.personalHeld ? conversation : null

useAgentDb({
  agentConversations: (() => ({
    findOne: (filter: { sessionId: string }) => Promise.resolve(matching(filter)),
    updateOne: (filter: { sessionId: string }, update: RecordUpdate) => {
      const record = matching(filter)?.personalHeld

      if (record)
        record.accounts = [
          ...new Set([...record.accounts, ...update.$addToSet['personalHeld.accounts'].$each]),
        ]

      return Promise.resolve({ matchedCount: record ? 1 : 0 })
    },
  })) as never,
  credentialSource: ((found: unknown) => Promise.resolve(found)) as never,
})
useModels({
  personalCredentials: (() => ({
    find: ({ userId }: { userId: string }) => ({
      toArray: () => {
        reads += 1

        return Promise.resolve(rows.filter((row) => row.userId === userId))
      },
    }),
  })) as never,
})

const row = (userId: string, provider: string, extra: Partial<PersonalCredential> = {}) =>
  ({
    _id: new ObjectId(),
    userId,
    provider,
    providerUserId: `${userId}-${provider}`,
    login: userId,
    ...extra,
  }) as PersonalCredential

const github = row('owner', 'github')
const linear = row('owner', 'linear')
const gmail = row('owner', 'gmail', { teamId: 'team-1' })
const otherTeamGmail = row('owner', 'gmail', { teamId: 'team-2', providerUserId: 'other' })
const robinhood = row('owner', 'robinhood')
const signedIn = row('owner', 'custom-mcp', { teamId: 'team-1', customMcpServerId: 'server-1' })
const theirGithub = row('teammate', 'github')
const theirGmail = row('teammate', 'gmail', { teamId: 'team-1' })
const theirSignIn = row('teammate', 'custom-mcp', {
  teamId: 'team-1',
  customMcpServerId: 'server-1',
})

beforeEach(() => {
  reads = 0
  rows = [
    github,
    linear,
    gmail,
    otherTeamGmail,
    robinhood,
    signedIn,
    theirGithub,
    theirGmail,
    theirSignIn,
  ]
  conversation = {
    sessionId: 'conv-1',
    userId: 'owner',
    teamId: 'team-1',
    personalHeld: { v: 1, accounts: [] },
  }
})

const start = (actorUserId = 'owner', humanTurn = true) =>
  noteUsableAccounts({
    sessionId: 'conv-1',
    teamId: 'team-1',
    actorUserId,
    ownerUserId: 'owner',
    humanTurn,
  })
function expectHeld(...held: PersonalCredential[]) {
  const accounts = conversation.personalHeld?.accounts

  expect(accounts?.length).toBe(held.length)
  expect(new Set(accounts)).toEqual(new Set(held.map(accountKeyOf)))
}

describe('noteHeld', () => {
  test('adds each account once and keeps the earlier ones', async () => {
    await noteHeld('conv-1', ['a'])
    await noteHeld('conv-1', ['a', 'b'])

    expect(conversation.personalHeld?.accounts).toEqual(['a', 'b'])
  })

  test('a conversation without a record gets none', async () => {
    delete conversation.personalHeld
    await noteHeld('conv-1', ['a'])

    expect(conversation.personalHeld).toBeUndefined()
  })
})

describe('noteUsableAccounts', () => {
  test('without a record it reads no accounts', async () => {
    delete conversation.personalHeld
    await start()

    expect(conversation.personalHeld).toBeUndefined()
    expect(reads).toBe(0)
  })

  test('no stored selection: all of the owner’s, except what needs a choice', async () => {
    await start()

    expectHeld(github, linear, gmail)
  })

  test('only the selected accounts', async () => {
    conversation.credentialAccess = {
      personalCredentialIds: ['gmail', 'robinhood'],
      githubInstallationIds: [],
      linearWorkspaceIds: [],
      mcpServerIds: ['server-1'],
    }
    await start()

    expectHeld(gmail, robinhood, signedIn)
  })

  test('a selected team workspace runs as the member unless the team identity is chosen', async () => {
    conversation.credentialAccess = {
      personalCredentialIds: [],
      githubInstallationIds: ['1'],
      linearWorkspaceIds: ['w'],
      teamIdentity: ['linear'],
    }
    await start()

    expectHeld(github)
  })

  test('a teammate’s message adds their GitHub and MCP sign-ins, and none of the owner’s', async () => {
    conversation.credentialAccess = {
      personalCredentialIds: ['github', 'gmail'],
      mcpServerIds: ['server-1'],
    }
    await start('teammate')

    expectHeld(theirGithub, theirSignIn)
  })

  test('a turn that acts for a teammate without their message adds only MCP sign-ins', async () => {
    conversation.credentialAccess = { mcpServerIds: ['server-1'] }
    await start('teammate', false)

    expectHeld(theirSignIn)
  })
})
