import { expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import { readBotBundle } from './archive'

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
  await expect(read(bundle({ bots: [{ ...bot, ...extra }] }))).rejects.toMatchObject({
    status: 400,
    code: 'missing_file_reference',
  })
})

test('a preview counts instructions with their file paths filled in', async () => {
  const files = [{ path: 'files/a.txt', destination: 'a.txt' }]
  const reference = '{{file:a.txt}}'
  const of = (length: number) =>
    read(
      bundle({
        bots: [{ ...bot, files, instructions: reference + 'x'.repeat(length - reference.length) }],
      }),
      { 'files/a.txt': strToU8('notes') },
    )

  await expect(of(8000)).rejects.toMatchObject({ code: 'import_text_too_long' })
  expect((await of(4000)).manifest.bots).toHaveLength(1)
})
