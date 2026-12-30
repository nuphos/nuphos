import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { botPersonaInstructions } from '@/lib/agent/bot-persona'
import { closeDb, connectDb } from '@/lib/db'

import { getConversations } from './conversations-list'
import { updateBotSelf } from './maintenance'
import { resolveInputRequest } from './pending-decision'
import { agentConversations } from './shared'

import type { InputRequest } from './pending-decision'

const teamId = randomUUID()
const userId = randomUUID()
const question = (id: string, category: InputRequest['category'] = 'preference') => ({
  id,
  category,
  question: id,
  askedAt: new Date(),
  status: 'open' as const,
})
const seed = (sessionId: string, fields = {}) =>
  agentConversations().insertOne({
    sessionId,
    teamId,
    userId,
    avatar: '07-ada',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...fields,
  })

describe.skipIf(!process.env.TEST_MONGODB_URI)('persisted Bot onboarding', () => {
  beforeAll(() => connectDb())
  afterAll(async () => {
    await agentConversations().deleteMany({ teamId })
    await closeDb()
  })

  test('setup stays answerable in chat and mixed approvals still enter the Inbox', async () => {
    await seed('setup-only', { botOnboarding: 'active', inputRequests: [question('purpose')] })
    await seed('mixed', {
      botOnboarding: 'active',
      inputRequests: [question('scope'), question('ship', 'approval')],
    })
    await seed('legacy', { botOnboarding: 'started', inputRequests: [question('old-work')] })
    await seed('established', { inputRequests: [question('ordinary')] })
    const options = { teamId, pendingDecision: true }
    const inbox = (await getConversations(userId, options)).conversations

    expect(inbox.map((row) => row.sessionId).sort((a, b) => a.localeCompare(b))).toEqual([
      'established',
      'legacy',
      'mixed',
    ])
    expect(inbox.find((row) => row.sessionId === 'mixed')?.inputRequests?.map((r) => r.id)).toEqual(
      ['ship'],
    )
    const chat = (await getConversations(userId, { ...options, includeOnboarding: true }))
      .conversations

    expect(chat.find((row) => row.sessionId === 'setup-only')?.inputRequests?.[0]?.id).toBe(
      'purpose',
    )
    expect(chat.find((row) => row.sessionId === 'mixed')?.inputRequests).toHaveLength(2)
  })

  test('completion atomically saves responsibilities only after setup questions close', async () => {
    await seed('complete', { botOnboarding: 'active', inputRequests: [question('confirm')] })
    const update = { instructions: 'Review release notes.', botOnboarding: 'completed' as const }

    expect(await updateBotSelf('complete', userId, teamId, update)).toBe(false)
    expect(await resolveInputRequest('complete', userId, 'confirm')).toBe(true)
    expect(await updateBotSelf('complete', 'someone-else', teamId, update)).toBe(false)
    expect(await updateBotSelf('complete', userId, 'another-team', update)).toBe(false)
    expect(await updateBotSelf('complete', userId, teamId, { botOnboarding: 'completed' })).toBe(
      false,
    )
    expect(await updateBotSelf('complete', userId, teamId, update)).toEqual(update)
    expect(await agentConversations().findOne({ sessionId: 'complete', teamId })).toMatchObject(
      update,
    )
    await agentConversations().updateOne(
      { sessionId: 'complete', teamId },
      { $push: { inputRequests: question('next-work') } },
    )
    const inbox = (await getConversations(userId, { teamId, pendingDecision: true })).conversations

    expect(inbox.find((row) => row.sessionId === 'complete')?.inputRequests?.[0]?.id).toBe(
      'next-work',
    )
  })

  test('a Bot rewriting its own instructions keeps the personality its owner picked', async () => {
    const section = botPersonaInstructions('coach')

    await seed('keeps-persona', { instructions: `Starter.\n\n${section}` })
    await seed('plain', { instructions: 'Starter.' })
    expect(
      await updateBotSelf('keeps-persona', userId, teamId, { instructions: 'You are tt.' }),
    ).toBeTruthy()
    expect(
      await updateBotSelf('plain', userId, teamId, { instructions: 'You are tt.' }),
    ).toBeTruthy()
    const saved = async (sessionId: string) =>
      (await agentConversations().findOne({ sessionId }))?.instructions

    expect(await saved('keeps-persona')).toBe(`You are tt.\n\n${section}`)
    expect(await saved('plain')).toBe('You are tt.')
  })

  test('a rewrite that does not fit beside the kept personality is refused (#8484)', async () => {
    const section = botPersonaInstructions('coach')
    const previous = `Starter.\n\n${section}`
    const room = 8000 - section.length - 2
    const rewrite = (length: number) =>
      updateBotSelf('limit-persona', userId, teamId, { instructions: 'x'.repeat(length) })
    const saved = async () =>
      (await agentConversations().findOne({ sessionId: 'limit-persona' }))?.instructions

    await seed('limit-persona', { instructions: previous })
    await expect(rewrite(room + 1)).rejects.toMatchObject({
      status: 400,
      details: { limit: 8000, length: 8001, overBy: 1 },
    })
    expect(await saved()).toBe(previous)
    expect(await rewrite(room)).toBeTruthy()
    expect(await saved()).toHaveLength(8000)
  })
})
