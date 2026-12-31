import { expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import { readBotBundle } from './archive'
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

test.each([
  ['instructions', { instructions: 'Read {{file:missing.txt}} first.' }],
  ['a schedule prompt', { schedules: [routine('Write {{file: as it is.')] }],
])('a preview refuses %s that name a file the export lacks', async (_, extra) => {
  expect(await refusal(read(bundle({ bots: [{ ...bot, ...extra }] })))).toMatchObject({
    status: 400,
    code: 'missing_file_reference',
    message:
      'Instructions or a schedule prompt names a file that is not in the export. Add the file or remove the "{{file:" text, then export again.',
  })
})

test.each([
  ['instructions', (text: string) => ({ instructions: text })],
  ['a schedule prompt', (text: string) => ({ schedules: [routine(text)] })],
])('a preview counts %s with the file paths filled in', async (_, extra) => {
  const files = [{ path: 'files/a.txt', destination: 'a.txt' }]
  const reference = '{{file:a.txt}}'
  // An import writes the path of the Bot's own folder, whose id is a UUID, over the reference.
  const filled = `imported/${crypto.randomUUID()}/a.txt`
  const of = (length: number) =>
    read(
      bundle({
        bots: [{ ...bot, files, ...extra(reference + 'x'.repeat(length - filled.length)) }],
      }),
      { 'files/a.txt': strToU8('notes') },
    )

  expect((await of(8000)).manifest.bots).toHaveLength(1)
  expect(await refusal(of(8001))).toMatchObject({
    code: 'import_text_too_long',
    message:
      'Instructions or a schedule prompt exceeds 8,000 characters once file paths are filled in. Shorten it, then export again.',
    details: { length: 8001, limit: 8000 },
  })
})
