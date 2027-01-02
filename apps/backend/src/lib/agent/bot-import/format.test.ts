import { expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import { readBotBundle } from './archive'
import { botBundleSchema, mayEnableSchedules } from './manifest'
import { refusal } from './refusal.fixture'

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

test('a file of a later version is refused by name, even with fields this version lacks', async () => {
  expect(await refusal(read(bundle({ version: 2, later: { field: true } })))).toMatchObject({
    status: 400,
    code: 'unsupported_bundle_version',
    message:
      'This file uses format version 2, and this Nuphos server reads version 1. Update the server, then import the file again.',
    details: { version: 2, supported: 1 },
  })
})

// No update can make these readable. 1e999 is valid JSON that parses to Infinity.
test.each(['0', '-1', '1.5', '1e999', '"2"', 'null'])(
  'version %s is a broken file, not a later version',
  async (version) => {
    const manifest = JSON.stringify(bundle()).replace('"version":1', `"version":${version}`)

    expect(
      (await refusal(readBotBundle(zipSync({ 'manifest.json': strToU8(manifest) })))).message,
    ).toContain('manifest does not match nuphos-bot-bundle version 1')
  },
)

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

test('an Orca export keeps its schedules disabled and cannot greet', () => {
  const orca = (extra: object = {}) =>
    bundle({ source: { application: 'orca', exportedAt: '2026-12-31T00:00:00Z' }, ...extra })

  expect(mayEnableSchedules(botBundleSchema.parse(orca()))).toBe(false)
  expect(botBundleSchema.safeParse(orca({ bots: [{ ...bot, greeting: 'Hi' }] })).success).toBe(
    false,
  )
})

// A bundle names providers as free text, so one written for a removed connector still imports.
test('a requirement for a connector Nuphos no longer has is still read', async () => {
  const requirements = [{ provider: 'zeabur', required: true, reason: 'Deploys the site' }]
  const source = { application: 'nuphos-template', templateId: 'site', version: '1.0.0' }
  const { manifest } = await read(bundle({ source, requirements }))

  expect(manifest.requirements).toEqual(requirements)
})
