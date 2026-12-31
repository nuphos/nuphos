import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import * as memorySlots from '@/lib/agent/memory-slots'
import { AppError } from '@/lib/errors'
import { capabilities } from '@/lib/identity/encryption'
import * as teamEncryption from '@/lib/team-encryption'
import { useAgentDb } from '@/lib/test/doubles/agent-db'
import { useDbChannels } from '@/lib/test/doubles/db-channels'
import { useTriggerService } from '@/lib/test/doubles/trigger-service'

import { newImportBatch } from './batch'
import { botBundleSchema } from './manifest'

// Imported after the doubles above register, so operations binds to them.
const { importOperations } = await import('./operations')

const TEAM = '0123456789abcdef01234567'
const owner = { userId: 'alice', teamId: TEAM, runtimeId: 'runtime', agentRuntime: 'codex' }
let created: Record<string, unknown>[] = []
// Whether the owner has connected the account an event Trigger watches.
let connected = true
// The memories the import gave the Bot.
let facts: string[] = []
// Whether createTrigger refuses an event routine for a reason other than its connection.
let failOther = false
// Whether the destination team is end-to-end encrypted.
let encrypted = false
const team = spyOn(teamEncryption, 'teamCapabilities').mockImplementation(() =>
  Promise.resolve(capabilities(encrypted ? 'on' : undefined)),
)
const memory = spyOn(memorySlots, 'getMemoryProvider').mockImplementation(
  () =>
    ({
      records: {
        importFacts: async (input: { facts: string[] }) => {
          facts.push(...input.facts)
        },
      },
    }) as never,
)

useAgentDb({
  getConversationBySessionId: (sessionId) =>
    Promise.resolve({ sessionId, userId: 'alice', teamId: TEAM, kind: 'channel' }),
  updateBotSelf: () => Promise.resolve(true),
  upsertConversationShell: () => Promise.resolve(),
  agentConversations: () => ({ updateOne: () => Promise.resolve({ matchedCount: 1 }) }),
})
useDbChannels({ addChannelAgent: () => Promise.resolve() })
useTriggerService({
  createTrigger: (input) => {
    if (input.triggerType === 'composio' && failOther)
      return Promise.reject(new AppError(400, 'invalid_composio_config', 'Bad config'))
    if (input.triggerType === 'composio' && !connected)
      return Promise.reject(
        new AppError(400, 'composio_credential_required', 'Connect your Gmail first'),
      )
    created.push(input as never)

    return Promise.resolve({ id: `trigger-${String(created.length)}`, name: input.name })
  },
})

const previous = { ...config.byos.composio }

afterAll(() => {
  Object.assign(config.byos.composio, previous)
  memory.mockRestore()
  team.mockRestore()
})
beforeEach(() => {
  created = []
  facts = []
  failOther = false
  connected = true
  encrypted = false
  Object.assign(config.byos.composio, { apiKey: 'key', webhookSecret: 'secret' })
})

const newMail = {
  key: 'new-mail',
  name: 'New mail',
  prompt: 'Look at the new email',
  requestedEnabled: true,
  timeZone: 'UTC',
  schedule: {
    kind: 'event',
    event: 'gmail.new_message',
    config: { query: 'category:primary' },
    payloadFilters: [{ path: 'sender_email', notIn: ['noreply@example.com'] }],
  },
}

const template = { application: 'nuphos-template', templateId: 'assistant', version: '1.0.0' }

function importTemplate(schedules: unknown[], source: object = template) {
  const manifest = botBundleSchema.parse({
    format: 'nuphos-bot-bundle',
    version: 1,
    source,
    bots: [{ key: 'assistant', name: 'Assistant', schedules }],
  })
  const batch = newImportBatch(owner, 'digest', manifest)
  const archive = { digest: 'digest', manifest, files: new Map(), expandedBytes: 0 }

  return importOperations(batch, archive, async () => {}, 'ask').bot(
    manifest.bots[0]!,
    batch.items[0]!,
    true,
  )
}

test('an event schedule becomes a turned-off email Trigger on the connected account', async () => {
  const warnings = await importTemplate([newMail])

  expect(warnings).toEqual([])
  expect(created).toHaveLength(1)
  expect(created[0]).toMatchObject({
    name: 'New mail',
    triggerType: 'composio',
    composio: { event: 'gmail.new_message', config: { query: 'category:primary' } },
    payloadFilters: [{ path: 'sender_email', notIn: ['noreply@example.com'] }],
    enabled: false,
  })
  expect(created[0]!.composio).not.toHaveProperty('credentialId')
})

test.each([
  ['nuphos-bot', false],
  ['grok-bot', true],
])('a schedule from %s that asks to be on is stored with enabled %p', async (application, on) => {
  const cron = { ...newMail, schedule: { kind: 'cron', expression: '0 8 * * *' } }

  await importTemplate([cron], { application, exportedAt: '2026-12-27T00:00:00Z' })

  expect(created).toHaveLength(1)
  expect(created[0]!.enabled).toBe(on)
})

test('without the account connected, the import goes on, says why and keeps the routine', async () => {
  connected = false
  const cron = {
    ...newMail,
    key: 'daily',
    name: 'Daily',
    schedule: { kind: 'cron', expression: '0 8 * * *' },
  }

  const warnings = await importTemplate([newMail, cron])

  expect(warnings).toEqual(['New mail: Connect your Gmail first'])
  expect(created).toHaveLength(1)
  expect(created[0]).toMatchObject({ triggerType: 'cron', cronExpression: '0 8 * * *' })
  // The Bot remembers the routine whole, to create it once the account is connected.
  expect(facts).toHaveLength(1)
  expect(facts[0]).toContain('"New mail"')
  expect(facts[0]).toContain('event gmail.new_message')
  expect(facts[0]).toContain('config {"query":"category:primary"}')
  expect(facts[0]).toContain(
    'payloadFilters [{"path":"sender_email","notIn":["noreply@example.com"]}]',
  )
  expect(facts[0]).toContain('Message: Look at the new email')
})

test('in an end-to-end encrypted team, the Bot keeps no memory of the waiting routine', async () => {
  connected = false
  encrypted = true

  expect(await importTemplate([newMail])).toEqual(['New mail: Connect your Gmail first'])
  expect(facts).toEqual([])
})

test('any other refusal of an event routine still fails the import', async () => {
  failOther = true
  await expect(importTemplate([newMail])).rejects.toThrow()
  expect(facts).toEqual([])
})

test('an unknown event, or a server without Composio, needs manual setup', async () => {
  const unknown = {
    ...newMail,
    key: 'other',
    schedule: { kind: 'event', event: 'slack.new_message' },
  }

  expect(await importTemplate([unknown])).toEqual(['New mail: this schedule requires manual setup'])

  Object.assign(config.byos.composio, { apiKey: undefined })
  expect(await importTemplate([newMail])).toEqual(['New mail: this schedule requires manual setup'])
  expect(created).toHaveLength(0)
})

test('the manifest refuses an event schedule with unknown fields', () => {
  const parse = (schedule: unknown) =>
    botBundleSchema.safeParse({
      format: 'nuphos-bot-bundle',
      version: 1,
      source: { application: 'nuphos-template', templateId: 'assistant', version: '1.0.0' },
      bots: [{ key: 'assistant', name: 'Assistant', schedules: [{ ...newMail, schedule }] }],
    }).success

  expect(parse(newMail.schedule)).toBe(true)
  expect(parse({ ...newMail.schedule, credentialId: 'abc' })).toBe(false)
  expect(
    parse({ kind: 'event', event: 'gmail.new_message', payloadFilters: [{ path: 'x', is: 'y' }] }),
  ).toBe(false)
})
