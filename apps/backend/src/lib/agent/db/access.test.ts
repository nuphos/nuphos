import { describe, expect, test } from 'bun:test'

import {
  canReply,
  conversationAccess,
  generalAccessOf,
  initialGeneralAccess,
  readableByFilter,
  readableConversationScope,
  readsConversation,
} from './access'

const base = { userId: 'owner', teamId: 'team' }

describe('conversationAccess', () => {
  test('the owner always has full access, even in a private session', () => {
    expect(conversationAccess({ ...base, generalAccess: 'none' }, 'owner', false)).toBe('owner')
  })

  test("a Slack channel's hidden record opens for no one, not even who connected it (#4936)", () => {
    const record = { ...base, kind: 'channel', external: 'slack', generalAccess: 'none' as const }

    expect(conversationAccess(record, 'owner', false)).toBeNull()
    expect(conversationAccess({ ...record, generalAccess: 'reply' }, 'teammate', true)).toBeNull()
  })

  test('older sessions without general access stay open to the team to read', () => {
    expect(conversationAccess(base, 'teammate', false)).toBe('view')
    expect(conversationAccess({ ...base, generalAccess: 'reply' }, 'teammate', false)).toBe('view')
  })

  test('a private session is closed to everyone not invited who may not use its computer', () => {
    expect(conversationAccess({ ...base, generalAccess: 'none' }, 'teammate', false)).toBeNull()
  })

  test('whoever may use the computer replies, invited or not', () => {
    for (const generalAccess of ['none', 'view'] as const) {
      expect(conversationAccess({ ...base, generalAccess }, 'teammate', true)).toBe('reply')
      expect(
        conversationAccess(
          { ...base, generalAccess, participantIds: ['teammate'] },
          'teammate',
          true,
        ),
      ).toBe('reply')
    }
  })

  test('a Bot is its owner’s alone, invited, team-wide or on a shared computer', () => {
    const bot = {
      ...base,
      avatar: '07-ada',
      generalAccess: 'view' as const,
      participantIds: ['teammate'],
    }

    expect(conversationAccess(bot, 'owner')).toBe('owner')
    expect(conversationAccess(bot, 'teammate', true)).toBeNull()
    expect(conversationAccess(bot, 'teammate')).toBeNull()
    expect(conversationAccess(bot, 'other')).toBeNull()
  })

  test('an invitee without the computer reads only', () => {
    const invited = { ...base, generalAccess: 'none' as const, participantIds: ['teammate'] }

    expect(conversationAccess(invited, 'teammate', false)).toBe('view')
  })

  test('on no one’s computer, being invited is what lets someone reply', () => {
    const invited = { ...base, generalAccess: 'view' as const, participantIds: ['teammate'] }

    expect(conversationAccess(invited, 'teammate')).toBe('reply')
    expect(conversationAccess(invited, 'other')).toBe('view')
    expect(conversationAccess({ ...base, generalAccess: 'none' }, 'other')).toBeNull()
  })

  test('an older view-only list or manager mark changes nothing', () => {
    const legacy = {
      ...base,
      generalAccess: 'none' as const,
      participantIds: ['viewer', 'manager'],
      viewOnlyIds: ['viewer'],
      managerIds: ['manager'],
    }

    expect(conversationAccess(legacy, 'viewer', true)).toBe('reply')
    expect(conversationAccess(legacy, 'manager', false)).toBe('view')
  })

  test('a personal conversation is the owner’s alone', () => {
    expect(conversationAccess({ userId: 'owner' }, 'teammate', true)).toBeNull()
  })
})

test('new sessions begin private unless a channel or trigger created them', () => {
  expect(initialGeneralAccess('app')).toBe('none')
  expect(initialGeneralAccess('mcp')).toBe('none')
  expect(initialGeneralAccess('agent.thread')).toBe('none')
  // A transcript sync can insert before /chat and carries no source.
  expect(initialGeneralAccess(undefined)).toBe('none')
  expect(initialGeneralAccess('slack.agent')).toBeUndefined()
  expect(initialGeneralAccess('discord.agent')).toBeUndefined()
  expect(initialGeneralAccess('lark.agent')).toBeUndefined()
  expect(initialGeneralAccess('agent.trigger')).toBeUndefined()
})

describe('edge cases', () => {
  test('only owner and reply may reply', () => {
    expect(canReply('owner')).toBe(true)
    expect(canReply('reply')).toBe(true)
    expect(canReply('view')).toBe(false)
    expect(canReply(null)).toBe(false)
  })

  test('a chat has no computer, so its team-wide reply stays', () => {
    const chat = { ...base, kind: 'channel' }

    expect(generalAccessOf(chat)).toBe('reply')
    expect(conversationAccess(chat, 'teammate', false)).toBe('reply')
    expect(conversationAccess({ ...chat, generalAccess: 'view' }, 'teammate', false)).toBe('view')
    expect(conversationAccess({ ...chat, generalAccess: 'none' }, 'teammate', false)).toBeNull()
  })

  test('general access is none or view', () => {
    expect(generalAccessOf({})).toBe('view')
    expect(generalAccessOf({ generalAccess: 'reply' })).toBe('view')
    expect(generalAccessOf({ generalAccess: 'none' })).toBe('none')
  })
})

describe('readableConversationScope', () => {
  test('without a team it is the owner alone', () => {
    expect(readableConversationScope({ sessionId: 's' }, 'viewer', undefined)).toEqual({
      sessionId: 's',
      userId: 'viewer',
      external: { $exists: false },
    })
  })

  test('with a team it adds who may read', () => {
    expect(readableConversationScope({ sessionId: 's' }, 'viewer', 'team')).toEqual({
      sessionId: 's',
      teamId: 'team',
      external: { $exists: false },
      ...readableByFilter('viewer'),
    })
  })
})

// The Mongo filter and the JS rule are two spellings of one decision. Evaluate
// the filter the way Mongo would over every combination and require that they
// agree, so neither can drift from the other.
function mongoMatches(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    if (key === '$or') {
      return (expected as Record<string, unknown>[]).some((clause) => mongoMatches(doc, clause))
    }
    if (key === '$nor') {
      return !(expected as Record<string, unknown>[]).some((clause) => mongoMatches(doc, clause))
    }
    const actual = doc[key]

    if (expected && typeof expected === 'object' && '$exists' in expected)
      return (actual !== undefined) === expected.$exists

    if (expected && typeof expected === 'object' && '$ne' in expected) {
      // $ne also matches a missing field, like Mongo.
      return Array.isArray(actual)
        ? !actual.includes(expected.$ne)
        : actual !== (expected as { $ne: unknown }).$ne
    }

    return Array.isArray(actual) ? actual.includes(expected) : actual === expected
  })
}

test('the readable scope admits exactly the viewers readsConversation admits', () => {
  const generals = [undefined, 'none', 'view', 'reply'] as const
  const memberships = [{}, { participantIds: ['viewer'] }, { participantIds: ['someone-else'] }]
  let checked = 0

  const kinds = [
    {},
    { avatar: '07-ada' },
    { kind: 'channel' },
    { kind: 'channel', avatar: 'x' },
    { kind: 'channel', external: 'slack' },
  ]

  for (const owner of ['owner', 'viewer'])
    for (const generalAccess of generals)
      for (const membership of memberships)
        for (const kind of kinds) {
          const doc = {
            userId: owner,
            teamId: 'team',
            ...(generalAccess ? { generalAccess } : {}),
            ...membership,
            ...kind,
          }

          expect(mongoMatches(doc, readableConversationScope({}, 'viewer', 'team'))).toBe(
            readsConversation(doc, 'viewer'),
          )
          checked++
        }
  expect(checked).toBe(120)
})
