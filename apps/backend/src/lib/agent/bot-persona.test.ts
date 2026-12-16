import { beforeEach, expect, test } from 'bun:test'

import { useTriggerService } from '@/lib/test/doubles/trigger-service'

import {
  BOT_PERSONA_CHECK_DELAY_MS,
  BOT_PERSONA_HEADING,
  botPersonaCheckInMessage,
  botPersonaInstructions,
  scheduleBotPersonaCheckIn,
} from './bot-persona'

type Input = Record<string, unknown>
let created: { input: Input; ctx: Input }[]
let fail = false

useTriggerService({
  createTrigger: (async (input: Input, ctx: Input) => {
    if (fail) throw new Error('quota')
    created.push({ input, ctx })

    return { id: 'trigger' }
  }) as never,
})
beforeEach(() => {
  created = []
  fail = false
})
test('the default personality carries the voice but none of the template setup', () => {
  const text = botPersonaInstructions()

  expect(text.startsWith(BOT_PERSONA_HEADING)).toBe(true)
  expect(text).toContain('Your voice')
  expect(text).toContain('How you text')
  expect(text).not.toContain('Getting set up')
  expect(text).not.toContain('Morning brief')
})
test('the check-in is one UTC minute after the delay, fires once and expires', async () => {
  const now = new Date('2026-12-31T22:30:20.000Z')

  await scheduleBotPersonaCheckIn('u', 't', 'bot', 'chat', now)
  const { input, ctx } = created[0] ?? { input: {}, ctx: {} }
  const at = new Date(now.getTime() + BOT_PERSONA_CHECK_DELAY_MS)

  expect(at.toISOString()).toBe('2027-01-01T02:30:20.000Z')
  expect(input).toMatchObject({
    triggerType: 'cron',
    cronExpression: '30 2 1 1 *',
    fireOnce: true,
    targetSessionId: 'bot',
    dedupeKey: 'bot-persona-check-in:bot',
  })
  expect((input.expiresAt as Date).getTime()).toBeGreaterThan(at.getTime())
  expect(input.messageTemplate).toContain(`expiresAt ${(input.expiresAt as Date).toISOString()}`)
  expect(ctx).toMatchObject({ userId: 'u', teamId: 't', via: 'bot_persona' })
})
test('the check-in asks once, offers a gentler voice and saves the change', () => {
  const text = botPersonaCheckInMessage('chat')

  expect(text).toContain('channelId chat')
  expect(text).toContain('request_user_decision')
  expect(text).toContain('Make it gentler')
  expect(text).toContain('update_self')
  expect(text).toContain(BOT_PERSONA_HEADING)
  expect(text).toContain('Never raise this check-in again')
})
test('the check-in is skipped when the owner already changed the voice', () => {
  const text = botPersonaCheckInMessage('chat')

  expect(text).toContain('already changed your voice')
  expect(text).toContain('post nothing')
  expect(text.indexOf('already changed your voice')).toBeLessThan(text.indexOf('channel_post'))
})
test('a check-in that cannot be scheduled never fails the Bot', async () => {
  fail = true
  await scheduleBotPersonaCheckIn('u', 't', 'bot', 'chat')
  expect(created).toHaveLength(0)
})
