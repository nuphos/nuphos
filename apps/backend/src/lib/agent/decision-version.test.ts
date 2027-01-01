import { beforeEach, describe, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'

import type * as dbActual from '@/lib/db'
import type { AgentConversation } from '@/lib/agent/db'
import type { InputRequest } from '@/lib/agent/db/pending-decision'

let conversation: AgentConversation | null = null
let afterRead: (() => void) | undefined

const matchesValue = (actual: unknown, expected: unknown): boolean => {
  if (expected === null) return actual === null || actual === undefined
  if (expected && typeof expected === 'object' && !Array.isArray(expected) && '$in' in expected) {
    const values = (expected as { $in: unknown[] }).$in

    return values.some((value) => matchesValue(actual, value))
  }

  return actual === expected
}

const matchesElement = (entry: Record<string, unknown>, filter: Record<string, unknown>) =>
  Object.entries(filter).every(([key, value]) => matchesValue(entry[key], value))

useDb({
  db: (() => ({
    collection: () => ({
      findOne: async () => {
        const snapshot = conversation

        if (afterRead) {
          const hook = afterRead

          afterRead = undefined
          hook()
        }

        return snapshot
      },
      updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        const elemMatch = (
          filter.inputRequests as { $elemMatch?: Record<string, unknown> } | undefined
        )?.$elemMatch

        if (!conversation || !Array.isArray(conversation.inputRequests)) return { matchedCount: 0 }
        if (
          !elemMatch ||
          !conversation.inputRequests.some((entry) => matchesElement(entry as never, elemMatch))
        )
          return { matchedCount: 0 }
        const pull = (update.$pull as { inputRequests?: { id: string } } | undefined)?.inputRequests
          ?.id
        const push = (
          update.$push as
            { closedInputRequests?: { $each?: Record<string, unknown>[] } } | undefined
        )?.closedInputRequests?.$each
        const closed = (conversation.closedInputRequests ?? []) as Record<string, unknown>[]

        conversation = {
          ...conversation,
          inputRequests: conversation.inputRequests.filter((entry) => entry.id !== pull),
          closedInputRequests: [...closed, ...(push ?? [])],
        } as AgentConversation

        return { matchedCount: 1 }
      },
    }),
  })) as unknown as typeof dbActual.db,
})

const { decisionVersion, resolveInputRequestIfVersion } = await import('./decision-version')

const base = (overrides: Partial<InputRequest> = {}): InputRequest =>
  ({
    id: 'q1',
    category: 'preference',
    question: 'Which region?',
    body: 'Pick a region.',
    options: ['us', 'eu'],
    askedAt: new Date('2026-01-01T00:00:00Z'),
    status: 'open',
    ...overrides,
  }) as InputRequest

beforeEach(() => {
  afterRead = undefined
  conversation = {
    sessionId: 's1',
    userId: 'u1',
    inputRequests: [base()],
  } as unknown as AgentConversation
})

describe('decisionVersion', () => {
  test('is deterministic and ignores unrelated fields like the question id and asked time', () => {
    const a = decisionVersion(base())
    const b = decisionVersion(
      base({ id: 'q2', askedAt: new Date('2026-01-02T00:00:00Z'), updatedAt: new Date() }),
    )

    expect(a).toBe(b)
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/u)
  })

  test.each([
    ['question', { question: 'Which region now?' }],
    ['body', { body: 'Pick a region carefully.' }],
    ['options', { options: ['us', 'eu', 'ap'] }],
    ['category', { category: 'approval' }],
    ['attachments', { files: ['g1'] }],
    ['multi-select', { multiSelect: true }],
    ['nested questions', { questions: [{ question: 'Which zone?', options: ['a', 'b'] }] }],
  ])('changes when %s changes', (_name, change) => {
    const before = decisionVersion(base())
    const after = decisionVersion(base(change as Partial<InputRequest>))

    expect(after).not.toBe(before)
  })
})

describe('resolveInputRequestIfVersion', () => {
  test('resolves when the expected version matches', async () => {
    const version = decisionVersion(base())
    const result = await resolveInputRequestIfVersion('s1', 'u1', 'q1', version)

    expect(result).toBe('resolved')
    expect(conversation?.inputRequests).toEqual([])
    expect(conversation?.closedInputRequests?.[0]).toMatchObject({ id: 'q1', outcome: 'answered' })
  })

  test('reports changed and leaves the open question untouched when content differs', async () => {
    const oldVersion = decisionVersion(base())
    const changed = base({ question: 'Which region, really?' })

    conversation = { ...conversation!, inputRequests: [changed] }
    const result = await resolveInputRequestIfVersion('s1', 'u1', 'q1', oldVersion)

    expect(result).toBe('changed')
    expect(conversation?.inputRequests).toEqual([changed])
    expect(conversation?.closedInputRequests).toBeUndefined()
  })

  test('reports not_open for a closed, dismissed, or missing question', async () => {
    const version = decisionVersion(base())

    conversation = { ...conversation!, inputRequests: [] }
    expect(await resolveInputRequestIfVersion('s1', 'u1', 'q1', version)).toBe('not_open')

    conversation = { ...conversation!, inputRequests: [{ ...base(), status: 'closed' as never }] }
    expect(await resolveInputRequestIfVersion('s1', 'u1', 'q1', version)).toBe('not_open')
  })

  test('a question that changes between read and write stays open and reports changed', async () => {
    const version = decisionVersion(base())

    afterRead = () => {
      conversation = {
        ...conversation!,
        inputRequests: [base({ question: 'Changed mid-answer?' })],
      }
    }
    const result = await resolveInputRequestIfVersion('s1', 'u1', 'q1', version)

    expect(result).toBe('changed')
    expect(conversation?.inputRequests?.[0]?.question).toBe('Changed mid-answer?')
  })
})
