import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import {
  bumpConversationActivity,
  conversationReadState,
  countUnreadConversations,
  markConversationRead,
} from './read-state'

import type * as dbActual from '@/lib/db'

type Doc = Record<string, unknown>

class FakeConversations {
  docs: Doc[] = []
  lastCountFilter: Doc | undefined
  private match(filter: Doc) {
    return this.docs.find((doc) =>
      Object.entries(filter).every(
        ([key, value]) =>
          key === '$or' || (key === 'external' ? doc[key] === undefined : doc[key] === value),
      ),
    )
  }
  async findOne(filter: Doc) {
    return this.match(filter) ?? null
  }
  async updateOne(filter: Doc, update: { $inc?: Record<string, number> }) {
    const doc = this.match(filter)

    if (!doc) return { matchedCount: 0 }
    for (const [key, by] of Object.entries(update.$inc ?? {})) {
      doc[key] = ((doc[key] as number | undefined) ?? 0) + by
    }

    return { matchedCount: 1 }
  }
  async findOneAndUpdate(filter: Doc, update: { $max: Record<string, number> }) {
    const doc = this.match(filter)

    if (!doc) return null
    for (const [path, value] of Object.entries(update.$max)) {
      const [key, member] = path.split('.') as [string, string | undefined]

      if (member) doc[key] ??= {}
      const into = member ? (doc[key] as Doc) : doc
      const at = member ?? key

      into[at] = Math.max((into[at] as number | undefined) ?? 0, value)
    }

    return doc
  }
  private matchesQuery(doc: Doc, filter: Doc): boolean {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$expr') {
        const a = typeof doc.activitySeq === 'number' ? doc.activitySeq : 0
        const r = typeof doc.readSeq === 'number' ? doc.readSeq : 0

        if (a <= r) return false
        continue
      }
      // The Bot DM exclusion needs real Mongo; bot-dm.mongo.test.ts covers it.
      if (key === '$nor') continue
      const val = doc[key]

      if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
        const op = cond as Doc

        if ('$exists' in op && (val !== undefined) !== op.$exists) return false
        if ('$ne' in op && val === op.$ne) return false
        if ('$type' in op && op.$type === 'string' && typeof val !== 'string') return false
        if ('$size' in op && (!Array.isArray(val) || val.length !== op.$size)) return false
        if ('$in' in op) {
          const list = op.$in as unknown[]
          const ok = Array.isArray(val) ? val.some((x) => list.includes(x)) : list.includes(val)

          if (!ok) return false
        }
        if ('$nin' in op) {
          const list = op.$nin as unknown[]

          if (list.includes(val)) return false
        }
        if ('$not' in op && typeof op.$not === 'object' && op.$not !== null) {
          const elemMatch = (op.$not as Doc).$elemMatch as Doc | undefined

          if (elemMatch && Array.isArray(val) && val.some((x) => x !== elemMatch.$ne)) return false
        }
        continue
      }
      if (Array.isArray(val)) {
        if (!val.includes(cond)) return false
      } else if (val !== cond) {
        return false
      }
    }

    return true
  }
  async distinct(field: string, filter: Doc) {
    const out = new Set<unknown>()

    for (const doc of this.docs) {
      if (!this.matchesQuery(doc, filter)) continue
      const val = doc[field]

      if (Array.isArray(val)) for (const x of val) out.add(x)
      else if (val !== undefined) out.add(val)
    }

    return [...out]
  }
  async countDocuments(filter: Doc) {
    this.lastCountFilter = filter
    if (this.docs.length === 1 && this.docs[0]?.sessionId === 's') return 2

    return this.docs.filter((doc) => this.matchesQuery(doc, filter)).length
  }
}

const conversations = new FakeConversations()

useDb({ db: () => ({ collection: () => conversations }) })

beforeEach(() => {
  conversations.docs = [{ sessionId: 's', userId: 'owner', teamId: 't' }]
})

const unreadBot = (sessionId: string) => ({
  sessionId,
  userId: 'owner',
  teamId: 't',
  avatar: '07-ada',
  watcherIds: ['owner'],
  activitySeq: 2,
})

describe('conversation read state', () => {
  test('conversations without markers read as zero, not unread', () => {
    expect(conversationReadState({})).toEqual({ activitySeq: 0, readSeq: 0, unread: false })
    expect(conversationReadState({ activitySeq: 3, readSeq: 'x' })).toEqual({
      activitySeq: 3,
      readSeq: 0,
      unread: true,
    })
  })

  test('each turn boundary is new activity until the owner reads it', async () => {
    await bumpConversationActivity('s', 'owner')
    await bumpConversationActivity('s', 'owner')
    expect(conversationReadState(conversations.docs[0]!).unread).toBe(true)

    expect(await markConversationRead('s', 'owner', 't', 2)).toEqual({
      activitySeq: 2,
      readSeq: 2,
      unread: false,
    })
  })

  test('the marker never moves backwards or past recorded activity', async () => {
    conversations.docs[0]!.activitySeq = 5
    await markConversationRead('s', 'owner', 't', 4)
    expect(await markConversationRead('s', 'owner', 't', 1)).toMatchObject({ readSeq: 4 })
    expect(await markConversationRead('s', 'owner', 't', 99)).toMatchObject({
      readSeq: 5,
      unread: false,
    })
    await bumpConversationActivity('s', 'owner')
    expect(conversationReadState(conversations.docs[0]!)).toEqual({
      activitySeq: 6,
      readSeq: 5,
      unread: true,
    })
  })

  test('only the owner can move the marker', async () => {
    expect(await markConversationRead('s', 'teammate', 't', 1)).toBeNull()
  })

  test('each member of a channel reads it for themselves', async () => {
    conversations.docs = [{ sessionId: 'c', userId: 'owner', teamId: 't', kind: 'channel' }]
    const channel = conversations.docs[0]!

    await bumpConversationActivity('c', 'owner')
    await bumpConversationActivity('c', 'owner')
    expect(conversationReadState(channel, 'member').unread).toBe(true)

    expect(await markConversationRead('c', 'member', 't', 2)).toEqual({
      activitySeq: 2,
      readSeq: 2,
      unread: false,
    })
    // The member's read is theirs alone: the owner still has it unread.
    expect(conversationReadState(channel, 'owner').unread).toBe(true)
    expect(channel.readSeq).toBeUndefined()
  })

  test('the unread count covers the owner’s own unarchived, watched chats in one team', async () => {
    expect(await countUnreadConversations('owner', 't')).toBe(2)
    expect(conversations.lastCountFilter).toMatchObject({
      userId: 'owner',
      teamId: 't',
      archivedAt: { $exists: false },
      watcherIds: 'owner',
    })
    // A teammate watching this conversation has no read marker on it.
    await countUnreadConversations('teammate', 't')
    expect(conversations.lastCountFilter).toMatchObject({
      userId: 'teammate',
      watcherIds: 'teammate',
    })
  })

  test('an unread Bot only in a group, multi-member, guest, or external channel still counts (#7359)', async () => {
    conversations.docs = [
      unreadBot('bot-dm'),
      {
        sessionId: 'chat-dm',
        userId: 'owner',
        teamId: 't',
        kind: 'channel',
        agentSessionIds: ['bot-dm'],
      },
      unreadBot('bot-group'),
      {
        sessionId: 'chat-group',
        userId: 'owner',
        teamId: 't',
        kind: 'channel',
        group: true,
        agentSessionIds: ['bot-group'],
      },
      unreadBot('bot-multi-bot'),
      {
        sessionId: 'chat-multi-bot',
        userId: 'owner',
        teamId: 't',
        kind: 'channel',
        agentSessionIds: ['bot-multi-bot', 'other-bot'],
      },
      unreadBot('bot-shared'),
      {
        sessionId: 'chat-shared',
        userId: 'owner',
        teamId: 't',
        kind: 'channel',
        agentSessionIds: ['bot-shared'],
        participantIds: ['teammate'],
      },
      unreadBot('bot-guest'),
      {
        sessionId: 'chat-guest',
        userId: 'teammate',
        teamId: 't',
        kind: 'channel',
        agentSessionIds: ['bot-guest'],
      },
      unreadBot('bot-external'),
      {
        sessionId: 'chat-external',
        userId: 'owner',
        teamId: 't',
        kind: 'channel',
        external: 'slack',
        agentSessionIds: ['bot-external'],
      },
    ]

    expect(await countUnreadConversations('owner', 't')).toBe(5)
  })
})
