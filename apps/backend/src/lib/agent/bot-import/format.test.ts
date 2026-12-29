import { expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import { readBotBundle } from './archive'
import { botBundleSchema } from './manifest'

const bot = { key: 'scribe', name: 'Scribe', instructions: 'Write release notes.' }
const bundle = (extra: object = {}) => ({
  format: 'nuphos-bot-bundle',
  version: 1,
  source: { application: 'grok-bot', exportedAt: '2026-12-27T00:00:00Z' },
  bots: [bot],
  ...extra,
})
const read = (manifest: object, files: Record<string, Uint8Array> = {}) =>
  readBotBundle(zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), ...files }))
const routine = (prompt: string) => ({
  key: 'weekly',
  name: 'Weekly',
  prompt,
  requestedEnabled: true,
  timeZone: 'Asia/Taipei',
  schedule: { kind: 'cron', expression: '0 10 * * 5' },
})

test('a file of another version is refused by name, even with fields this version lacks', async () => {
  await expect(read(bundle({ version: 2, later: { field: true } }))).rejects.toMatchObject({
    status: 400,
    code: 'unsupported_bundle_version',
  })
})

test('a field this version does not know is refused at every level', () => {
  for (const extra of [
    { later: true },
    { bots: [{ ...bot, later: true }] },
    { bots: [{ ...bot, schedules: [{ ...routine('Draft'), later: true }] }] },
    { bots: [{ ...bot, manualTasks: [{ name: 'A', prompt: '', reason: 'B', later: true }] }] },
  ])
    expect(botBundleSchema.safeParse(bundle(extra)).success).toBe(false)
})

test.each([
  ['a known code', { code: 'prompt_too_long', values: { length: 8001, limit: 8000 } }],
  ['a code it does not know', { code: 'from_a_later_version', values: { other: 'x' } }],
  ['no code', {}],
])('a manual task with %s keeps its sentence', (_, extra) => {
  const task = { name: 'Weekly', prompt: '', reason: 'The prompt is too long', ...extra }
  const parsed = botBundleSchema.parse(bundle({ bots: [{ ...bot, manualTasks: [task] }] }))

  expect(parsed.bots[0]!.manualTasks).toEqual([task])
})
