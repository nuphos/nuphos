import { deflateRawSync } from 'node:zlib'

import { describe, expect, test } from 'bun:test'

import { readBotBundle } from './archive'
import { botBundleSchema, bundlePath } from './manifest'
import { refusal } from './refusal.fixture'

const manifest = () => ({
  format: 'nuphos-bot-bundle',
  version: 1,
  source: { application: 'grok-bot', exportedAt: '2026-11-11T00:00:00Z' },
  bots: [{ key: 'research', name: 'Research', instructions: 'Write cited briefs.' }],
  chats: [{ key: 'desk', name: 'Desk', members: ['research'], lead: 'research' }],
})

// A stored ZIP fixture writer, independent of the reader; also permits deliberately malformed headers.
function zip(
  files: [string, string][],
  options: { mode?: number; flags?: number; deflate?: boolean } = {},
) {
  const locals: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0

  for (const [path, text] of files) {
    const name = Buffer.from(path)
    const data = Buffer.from(text)
    let crc = -1

    for (const byte of data) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
    crc = (crc ^ -1) >>> 0
    const compressed = options.deflate ? deflateRawSync(data) : data
    const header = Buffer.alloc(30)

    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(options.flags ?? 0x800, 6)
    header.writeUInt16LE(options.deflate ? 8 : 0, 8)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    locals.push(header, name, compressed)
    const central = Buffer.alloc(46)

    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(0x314, 4)
    header.copy(central, 6, 4, 26)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(((options.mode ?? 0x81a4) << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    directory.push(central, name)
    offset += header.length + name.length + compressed.length
  }
  const entries = Buffer.concat(directory)
  const end = Buffer.alloc(22)

  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(entries.length, 12)
  end.writeUInt32LE(offset, 16)

  return Buffer.concat([...locals, entries, end])
}

const bundle = (extra: [string, string][] = [], value: unknown = manifest()) =>
  zip([['manifest.json', JSON.stringify(value)], ...extra])

describe('independent Bot bundle admission', () => {
  test('reads a bundle without provider execution and keeps source references', async () => {
    const archive = await readBotBundle(bundle())

    expect(archive.manifest.bots[0]?.key).toBe('research')
    expect(archive.manifest.chats[0]?.lead).toBe('research')
    expect(archive.digest).toHaveLength(64)
    expect(archive.manifest.bots[0]?.schedules).toEqual([])
  })

  test('supports actual deflate content', async () => {
    expect(
      (await readBotBundle(zip([['manifest.json', JSON.stringify(manifest())]], { deflate: true })))
        .manifest.bots,
    ).toHaveLength(1)
  })

  test.each([
    '../escape',
    '/absolute',
    'C:/drive',
    'folder\\escape',
    'a/../b',
    '.env.local',
    'private-key.pem',
  ])('refuses unsafe path %s', async (path) => {
    expect(bundlePath(path)).toBe(false)
    await refusal(readBotBundle(bundle([[path, 'unsafe']])))
  })

  test('refuses a ZIP over 100 MB, the most a Cloudflare-fronted server takes in one request', async () => {
    expect((await refusal(readBotBundle(new Uint8Array(100_000_001)))).message).toContain(
      'upload limit',
    )
  })

  test('does not refuse a ZIP of exactly 100 MB at the size check', async () => {
    expect((await refusal(readBotBundle(new Uint8Array(100_000_000)))).message).not.toContain(
      'upload limit',
    )
  })

  test('lets other work run between the entries of a large bundle', async () => {
    const names = Array.from({ length: 50 }, (_, index) => `notes/${index}.md`)
    const value = manifest()
    const bot = { ...value.bots[0], files: names.map((path) => ({ path, destination: path })) }
    const files = names.map((path): [string, string] => [path, 'Weekly notes.'])
    let turns = 0
    let parsing = true
    const tick = () => {
      turns++
      if (parsing) setImmediate(tick)
    }

    setImmediate(tick)
    await readBotBundle(bundle(files, { ...value, bots: [bot] }))
    parsing = false

    // One turn per entry while inflating, and one per scanned name and content.
    expect(turns).toBeGreaterThanOrEqual(names.length * 3)
  })

  test('rejects links, encrypted archives and normalized duplicate paths', async () => {
    const files: [string, string][] = [['manifest.json', JSON.stringify(manifest())]]

    expect((await refusal(readBotBundle(zip(files, { mode: 0xa1ff })))).message).toContain('links')
    expect((await refusal(readBotBundle(zip(files, { flags: 1 })))).message).toContain('encryption')
    expect(
      (await readBotBundle(zip(files, { flags: 0x802, deflate: true }))).manifest.bots,
    ).toHaveLength(1)
    expect((await refusal(readBotBundle(bundle([['Manifest.json', '{}']])))).message).toContain(
      'duplicate',
    )
    expect(
      (
        await refusal(
          readBotBundle(
            bundle([
              ['é.txt', 'a'],
              ['e\u0301.txt', 'b'],
            ]),
          ),
        )
      ).message,
    ).toContain('duplicate')
  })

  test('checks CRC and does not trust the local header name', async () => {
    const damaged = bundle()

    damaged[45] = damaged[45]! ^ 1
    expect((await refusal(readBotBundle(damaged))).message).toContain('integrity')
    const mismatch = bundle()

    mismatch[30] = 88
    expect((await refusal(readBotBundle(mismatch))).message).toContain('headers disagree')
  })

  test('rejects undeclared files and missing referenced files', async () => {
    expect(
      (await refusal(readBotBundle(bundle([['notes.txt', 'do not silently carry me']])))).message,
    ).toContain('undeclared')
    const value = {
      ...manifest(),
      bots: [{ ...manifest().bots[0], files: [{ path: 'files/plan.md', destination: 'plan.md' }] }],
    }

    expect((await refusal(readBotBundle(bundle([], value)))).message).toContain('missing file')
    expect(
      (await readBotBundle(bundle([['files/plan.md', '# Plan']], value))).files.has(
        'files/plan.md',
      ),
    ).toBe(true)
  })

  test('detects fake secrets in parsed fields despite JSON escapes and in file contents', async () => {
    const fake = `ghp_${'a'.repeat(30)}`
    const escaped = JSON.stringify(manifest()).replace(
      'Write cited briefs.',
      fake.replace('g', '\\u0067'),
    )

    expect((await refusal(readBotBundle(zip([['manifest.json', escaped]])))).message).toContain(
      'secret-bearing',
    )
    const value = {
      ...manifest(),
      bots: [
        { ...manifest().bots[0], files: [{ path: 'files/notes.md', destination: 'notes.md' }] },
      ],
    }

    expect(
      (await refusal(readBotBundle(bundle([['files/notes.md', fake]], value)))).message,
    ).toContain('secret-bearing')
    const withComment = bundle([])
    const comment = Buffer.from(fake)

    withComment.writeUInt16LE(comment.length, withComment.length - 2)
    expect((await refusal(readBotBundle(Buffer.concat([withComment, comment])))).message).toContain(
      'secret-bearing',
    )
  })

  test('accepts ordinary prose, code and links that only resemble secrets', async () => {
    for (const text of [
      'GitHub token: reconnect in Nuphos.',
      'Credentials: reconnect in Nuphos settings.',
      'Use the type `password: string` in the form model.',
      'See https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit',
    ]) {
      const value = { ...manifest(), bots: [{ ...manifest().bots[0], instructions: text }] }

      expect(
        (await readBotBundle(zip([['manifest.json', JSON.stringify(value)]]))).manifest.bots,
      ).toHaveLength(1)
    }
  })

  test('still refuses a keyed credential in instructions and workspace files', async () => {
    const key = `OPENAI_API_KEY=sk-proj-${'a1B2'.repeat(8)}`
    const inline = { ...manifest(), bots: [{ ...manifest().bots[0], instructions: key }] }

    expect(
      (await refusal(readBotBundle(zip([['manifest.json', JSON.stringify(inline)]])))).message,
    ).toContain('secret-bearing')
    const value = {
      ...manifest(),
      bots: [{ ...manifest().bots[0], files: [{ path: 'files/run.sh', destination: 'run.sh' }] }],
    }

    expect(
      (
        await refusal(
          readBotBundle(bundle([['files/run.sh', `deploy --token ${'x9Y8'.repeat(6)}`]], value)),
        )
      ).message,
    ).toContain('secret-bearing')
  })

  test('reads a large skill file quickly', async () => {
    const value = manifest()
    const skills = [{ key: 'demo', directory: 'skills/demo' }]
    const input = bundle([['skills/demo/SKILL.md', 'token'.repeat(40_000)]], {
      ...value,
      bots: [{ ...value.bots[0], skills }],
    })
    const started = performance.now()

    await readBotBundle(input)
    expect(performance.now() - started).toBeLessThan(1500)
  }, 30_000)

  test('rejects highly expanding ZIP data before inflation', async () => {
    expect(
      (
        await refusal(
          readBotBundle(zip([['manifest.json', 'a'.repeat(100_000)]], { deflate: true })),
        )
      ).message,
    ).toContain('ratio')
  })

  test('validates keys, chat membership, versions and schedule timezones', async () => {
    expect(botBundleSchema.safeParse({ ...manifest(), version: 2 }).success).toBe(false)
    expect(
      botBundleSchema.safeParse({ ...manifest(), bots: [...manifest().bots, ...manifest().bots] })
        .success,
    ).toBe(false)
    expect(
      botBundleSchema.safeParse({
        ...manifest(),
        chats: [{ key: 'desk', name: 'Desk', members: ['missing'] }],
      }).success,
    ).toBe(false)
    const schedules = [
      {
        key: 'daily',
        name: 'Daily',
        prompt: 'Brief',
        timeZone: 'Invalid/Zone',
        schedule: { kind: 'cron', expression: '0 9 * * *' },
      },
    ]

    expect(
      botBundleSchema.safeParse({ ...manifest(), bots: [{ ...manifest().bots[0], schedules }] })
        .success,
    ).toBe(false)
  })
})

test('template bundles preserve complete skill packages and require all referenced assets', async () => {
  const value = {
    format: 'nuphos-bot-bundle',
    version: 1,
    source: { application: 'nuphos-template', templateId: 'research', version: '1.0.0' },
    bots: [
      {
        key: 'research',
        name: 'Research',
        skills: [{ key: 'research', version: '1.0.0', directory: 'skills/research' }],
      },
    ],
  }
  const files: [string, string][] = [
    ['manifest.json', JSON.stringify(value)],
    [
      'skills/research/SKILL.md',
      '# Research\nRead references/guide.md and run scripts/research.ts.',
    ],
    ['skills/research/references/guide.md', 'Cite each source.'],
    ['skills/research/scripts/research.ts', 'export const topic = "public research"'],
  ]
  const bundle = await readBotBundle(zip(files))

  expect(bundle.files.has('skills/research/references/guide.md')).toBe(true)
  expect(bundle.files.has('skills/research/scripts/research.ts')).toBe(true)
  await refusal(readBotBundle(zip(files.filter(([path]) => !path.endsWith('SKILL.md')))))
})
