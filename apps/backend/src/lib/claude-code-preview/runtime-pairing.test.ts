import { randomBytes } from 'node:crypto'

import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { config } from '@/config'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { ClaudeCodeRuntimeDoc } from './runtime-registry'
import type { NuphosTeam, NuphosUser } from '@/lib/identity/types'

const previousKey = config.claudeCodePreview.tokenEncryptionKey

config.claudeCodePreview.tokenEncryptionKey = randomBytes(32).toString('base64')
afterAll(() => {
  config.claudeCodePreview.tokenEncryptionKey = previousKey
})
useIdentity({
  getTeamsByIds: (ids: string[]) =>
    Promise.resolve(ids.map((id) => ({ id, name: 'Platform' }) as NuphosTeam)),
  getNuphosUserById: () => Promise.resolve({ name: 'Ada Admin' } as NuphosUser),
})

let docs: ClaudeCodeRuntimeDoc[] = []
const field = (doc: ClaudeCodeRuntimeDoc, name: string) =>
  (doc as unknown as Record<string, unknown>)[name]
const matches = (doc: ClaudeCodeRuntimeDoc, query: Record<string, unknown>) =>
  Object.entries(query).every(([name, value]) =>
    value && typeof value === 'object' && '$exists' in value
      ? (field(doc, name) !== undefined) === value.$exists
      : field(doc, name) === value,
  )

useDb({
  db: () => ({
    collection: () => ({
      find: (query: Record<string, unknown>) => ({
        sort: () => ({
          toArray: () => Promise.resolve(docs.filter((doc) => matches(doc, query))),
        }),
      }),
      findOne: (query: Record<string, unknown>) =>
        Promise.resolve(docs.find((doc) => matches(doc, query)) ?? null),
      insertOne: (doc: ClaudeCodeRuntimeDoc) => {
        docs.push(doc)

        return Promise.resolve({ insertedId: doc._id })
      },
      updateOne: (
        query: Record<string, unknown>,
        update: { $set?: Partial<ClaudeCodeRuntimeDoc>; $unset?: Record<string, unknown> },
      ) => {
        const doc = docs.find((item) => matches(item, query))

        if (doc) {
          Object.assign(doc, update.$set)
          for (const name of Object.keys(update.$unset ?? {}))
            delete (doc as unknown as Record<string, unknown>)[name]
        }

        return Promise.resolve({ matchedCount: doc ? 1 : 0, modifiedCount: doc ? 1 : 0 })
      },
      deleteOne: (query: Record<string, unknown>) => {
        const index = docs.findIndex((doc) => matches(doc, query))

        if (index !== -1) docs.splice(index, 1)

        return Promise.resolve({ deletedCount: index === -1 ? 0 : 1 })
      },
    }),
  }),
})

const { removeTeamRuntime } = await import('./runtime-registry')
const { pairedBindingRevoked } = await import('./runtime-pairing')
const { sealRuntimeAuthKey } = await import('./runtime-registry-credentials')

type Call = { url: string; method: string; body?: unknown; authorization?: string }
let calls: Call[] = []
let respond: (call: Call) => Response
const originalFetch = globalThis.fetch
const publicBackendUrl = config.agent.publicBackendUrl

function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  const call: Call = {
    url: input instanceof Request ? input.url : input.toString(),
    method: init?.method ?? 'GET',
    ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
    ...(headers.get('authorization') ? { authorization: headers.get('authorization')! } : {}),
  }

  calls.push(call)

  return Promise.resolve(respond(call))
}

beforeEach(() => {
  docs = []
  calls = []
  respond = () => new Response(null)
  config.agent.publicBackendUrl = 'https://api.nuphos.test'
  globalThis.fetch = fakeFetch as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  config.agent.publicBackendUrl = publicBackendUrl
})

function pairedDoc(): ClaudeCodeRuntimeDoc {
  return {
    _id: 'runtime-1',
    teamId: 'team-1',
    url: 'wss://agent.example.com/acp',
    provider: 'claude-code',
    status: 'active',
    authKeyEnvelope: sealRuntimeAuthKey(`nrt_b1_${'t'.repeat(43)}`),
    controlKeyEnvelope: sealRuntimeAuthKey(`nrc_b1_${'c'.repeat(43)}`),
    pairing: {
      bindingId: 'b1',
      runtimeInstanceId: 'instance-1',
      pairedAt: new Date(),
      pairedByUserId: 'user-1',
    },
    createdByUserId: 'user-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  }
}

describe('removal and status', () => {
  test('removing a paired row revokes its binding', async () => {
    docs = [pairedDoc()]

    expect(await removeTeamRuntime('team-1', 'runtime-1')).toBe(true)
    expect(calls).toEqual([
      {
        url: 'https://agent.example.com/_openab/bindings/self/revoke',
        method: 'POST',
        authorization: `Bearer nrc_b1_${'c'.repeat(43)}`,
      },
    ])
  })

  test('a 401 from the binding self-check reads as revoked; anything else does not', async () => {
    docs = [pairedDoc()]

    respond = () => new Response(null, { status: 401 })
    expect(await pairedBindingRevoked('team-1', 'runtime-1')).toBe(true)
    respond = () => new Response(null, { status: 503 })
    expect(await pairedBindingRevoked('team-1', 'runtime-1')).toBe(false)
    respond = () => Response.json({ bindingId: 'b1', state: 'active' })
    expect(await pairedBindingRevoked('team-1', 'runtime-1')).toBe(false)
  })
})
