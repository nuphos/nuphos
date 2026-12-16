import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import { setConversationParent } from './maintenance'

import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') return true
    if (key === '$nor') return !(value as Doc[]).some((sub) => matches(doc, sub))
    const actual = doc[key]

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const op = value as { $in?: unknown[]; $ne?: unknown; $type?: string; $exists?: boolean }

      if (op.$in) return op.$in.includes(actual)
      if (op.$ne !== undefined) return actual !== op.$ne
      if (op.$type) return typeof actual === op.$type
      if (op.$exists !== undefined) return (actual !== undefined) === op.$exists
    }

    return actual === value
  })
}

class FakeConversations {
  docs: Doc[] = []
  find(filter: Doc) {
    return { toArray: async () => this.docs.filter((doc) => matches(doc, filter)) }
  }
  async findOne(filter: Doc) {
    return this.docs.find((doc) => matches(doc, filter)) ?? null
  }
  async updateOne(filter: Doc, update: { $set?: Doc; $unset?: Doc }) {
    const doc = this.docs.find((d) => matches(d, filter))

    if (!doc) return { matchedCount: 0 }
    Object.assign(doc, update.$set)
    for (const key of Object.keys(update.$unset ?? {})) delete doc[key]

    return { matchedCount: 1 }
  }
  async updateMany(filter: Doc, update: { $set?: Doc; $unset?: Doc }) {
    const hits = this.docs.filter((d) => matches(d, filter))

    for (const doc of hits) {
      Object.assign(doc, update.$set)
      for (const key of Object.keys(update.$unset ?? {})) delete doc[key]
    }

    return { modifiedCount: hits.length }
  }
}

const conversations = new FakeConversations()

useDb({ db: (() => ({ collection: () => conversations })) as unknown as typeof dbActual.db })

const parentOf = (sessionId: string) =>
  conversations.docs.find((doc) => doc.sessionId === sessionId)?.parentSessionId

beforeEach(() => {
  conversations.docs = [
    { sessionId: 'manager', userId: 'u', teamId: 't' },
    { sessionId: 'worker', userId: 'u', teamId: 't' },
    { sessionId: 'nested', userId: 'u', teamId: 't', parentSessionId: 'worker' },
    { sessionId: 'other-team', userId: 'u', teamId: 'x' },
    { sessionId: 'other-user', userId: 'v', teamId: 't' },
  ]
})

describe('setConversationParent', () => {
  test('nests a conversation under another one of the same owner and team', async () => {
    expect(await setConversationParent('worker', 'u', 't', 'manager')).toBe('ok')
    expect(parentOf('worker')).toBe('manager')
  })

  test('null unlinks', async () => {
    expect(await setConversationParent('nested', 'u', 't', null)).toBe('ok')
    expect(parentOf('nested')).toBeUndefined()
  })

  test('rejects itself, a descendant, and conversations outside the owner and team', async () => {
    for (const parent of ['worker', 'nested', 'other-team', 'other-user', 'missing']) {
      expect(await setConversationParent('worker', 'u', 't', parent)).toBe('invalid_parent')
    }
    expect(parentOf('worker')).toBeUndefined()
  })

  test('reports a conversation the caller does not own', async () => {
    expect(await setConversationParent('other-user', 'u', 't', 'manager')).toBe('not_found')
    expect(await setConversationParent('other-user', 'u', 't', null)).toBe('not_found')
  })

  test('clears watcherIds across the non-Bot subtree when reparenting under a Bot (#7276)', async () => {
    conversations.docs.push(
      { sessionId: 'bot-1', userId: 'u', teamId: 't', avatar: '07-ada', watcherIds: ['u'] },
      {
        sessionId: 'bot-nested',
        userId: 'u',
        teamId: 't',
        avatar: '02-leonardo',
        parentSessionId: 'nested',
        watcherIds: ['u'],
      },
    )
    conversations.docs.find((d) => d.sessionId === 'worker')!.watcherIds = ['u', 'teammate']
    conversations.docs.find((d) => d.sessionId === 'nested')!.watcherIds = ['u']

    expect(await setConversationParent('worker', 'u', 't', 'bot-1')).toBe('ok')
    expect(conversations.docs.find((d) => d.sessionId === 'worker')?.watcherIds).toEqual([])
    expect(conversations.docs.find((d) => d.sessionId === 'nested')?.watcherIds).toEqual([])
    // A nested Bot is its own tree (NOT_A_BOT) and keeps its watchers.
    expect(conversations.docs.find((d) => d.sessionId === 'bot-nested')?.watcherIds).toEqual(['u'])
  })
})
