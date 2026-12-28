import { expect, test } from 'bun:test'

import { applyImportBatch, newImportBatch } from './batch'
import { botBundleSchema } from './manifest'

const exportedAt = '2026-12-27T00:00:00Z'
const bot = {
  key: 'scribe',
  name: 'Scribe',
  instructions: 'Write release notes.',
  skills: [{ key: 'notes', directory: 'skills/notes' }],
  schedules: [
    {
      key: 'weekly',
      name: 'Weekly',
      prompt: 'Draft the notes',
      requestedEnabled: true,
      timeZone: 'Asia/Taipei',
      schedule: { kind: 'cron', expression: '0 10 * * 5' },
    },
  ],
  manualTasks: [{ name: 'Build finished', prompt: '', reason: 'Webhook Trigger' }],
}
const bundle = (extra: object = {}) => ({
  format: 'nuphos-bot-bundle',
  version: 1,
  source: { application: 'nuphos-bot', exportedAt },
  bots: [bot],
  ...extra,
})

test('a Bot export accepts skills without a version and manual tasks without a prompt', () => {
  const parsed = botBundleSchema.parse(bundle())

  expect(parsed.source).toEqual({ application: 'nuphos-bot', exportedAt })
  expect(parsed.bots[0]!.manualTasks).toEqual(bot.manualTasks)
})

test('a Bot export carries one Bot and nothing private', () => {
  for (const extra of [
    { bots: [bot, { ...bot, key: 'other' }] },
    { chats: [{ key: 'group', name: 'Group', members: ['scribe'] }] },
    { bots: [{ ...bot, memories: ['Private fact'] }] },
    { bots: [{ ...bot, files: [{ path: 'notes.txt', destination: 'notes.txt' }] }] },
    { bots: [{ ...bot, greeting: 'Hello' }] },
    { bots: [{ ...bot, runtimeId: 'private-runtime' }] },
    { requirements: [{ provider: 'github', required: true, reason: 'Read issues' }] },
    { source: { application: 'nuphos-bot', exportedAt, teamId: 'private-team' } },
    { source: { application: 'nuphos-bot' } },
  ])
    expect(botBundleSchema.safeParse(bundle(extra)).success).toBe(false)
})

test('an unknown source is refused', () => {
  const source = { application: 'something-else', exportedAt }

  expect(botBundleSchema.safeParse(bundle({ source })).success).toBe(false)
})

test.each([
  ['nuphos-bot', true, false],
  ['nuphos-bot', false, false],
  // Editing the source label still leaves the importer's own choice in charge.
  ['grok-bot', false, false],
  ['grok-bot', true, true],
])('%s with enableSchedules %p passes %p to the import', async (application, asked, expected) => {
  const manifest = botBundleSchema.parse(bundle({ source: { application, exportedAt } }))
  const owner = { userId: 'alice', teamId: 'team', runtimeId: 'runtime', agentRuntime: 'codex' }
  const enabled: boolean[] = []

  await applyImportBatch(
    newImportBatch(owner, 'digest', manifest),
    owner,
    { botKeys: ['scribe'], chatKeys: [], enableSchedules: asked },
    {
      checkAccess: async () => {},
      save: async () => {},
      bot: async (_source, _item, enableSchedules) => {
        enabled.push(enableSchedules)

        return []
      },
      chat: async () => [],
    },
  )

  expect(enabled).toEqual([expected])
})
