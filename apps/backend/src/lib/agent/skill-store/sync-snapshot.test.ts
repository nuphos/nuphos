import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { botSkillBundle } from '@/lib/claude-code-preview/native-skills'

import { materializeMergedSkillsDir } from './merge'
import { botSkillsScope } from './service'
import * as store from './skills-s3'
import { syncScope } from './sync'

import type { SkillsS3Client } from './skills-s3'

const teamId = '64f1a2b3c4d5e6f7a8b9c0e1'
const userId = '64f1a2b3c4d5e6f7a8b9c0e2'
const names = Array.from({ length: 35 }, (_, i) => `skill-${String(i).padStart(2, '0')}`)
let version = 'old'
const spies = [
  spyOn(store, 'isSkillsS3Configured').mockReturnValue(true),
  spyOn(store, 'getSkillsStore').mockReturnValue({
    listUnderPrefix: (prefix: string) =>
      Promise.resolve(
        names.map((name) => ({
          key: `${prefix}${name}/SKILL.md`,
          etag: version,
          size: 3,
          lastModified: new Date(0),
        })),
      ),
    getObjectBody: () => Promise.resolve(Buffer.from(version)),
  } as unknown as SkillsS3Client),
]
const scopeDir = (scope: string) => path.join(config.skillsStore.cacheDir, scope)
const teamScope = `teams/${teamId}`

beforeEach(async () => {
  version = 'old'
  await fs.rm(scopeDir(teamScope), { recursive: true, force: true })
  await fs.rm(path.join(config.skillsStore.cacheDir, '.merged', `team-${teamId}`), {
    recursive: true,
    force: true,
  })
})

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

/** What a turn of this Bot is given: the set of versions among its skill files. */
async function botAnswer(bot: string) {
  // No wait: answered from the cache while a sync is still running.
  const bundle = await botSkillBundle(teamId, userId, bot, 0)
  const { files } = await bundle!.read()

  expect(files.map((file) => file.path)).toEqual(names.map((name) => `${name}/SKILL.md`))

  return new Set(files.map((file) => Buffer.from(file.contentBase64, 'base64').toString()))
}

test('a request made while a sync is writing gets one complete version', async () => {
  const bot = 'bot-snapshot'
  const scope = botSkillsScope(teamId, userId, bot)

  await fs.rm(scopeDir(scope), { recursive: true, force: true })
  await syncScope(scope)
  version = 'new'
  const write = fs.writeFile.bind(fs)
  let writes = 0
  let during: Set<string> | undefined
  const spy = spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
    // Twenty files in: some of the new version is on disk and some is not.
    if (++writes === 20) during = await botAnswer(bot)
    await write(...args)
  })

  try {
    await syncScope(scope)
  } finally {
    spy.mockRestore()
  }
  expect(during).toEqual(new Set(['old']))
  expect(await botAnswer(bot)).toEqual(new Set(['new']))
})

test('a merged tree holds the version its fingerprint names, even if a sync lands meanwhile', async () => {
  await syncScope(teamScope)
  const copy = fs.cp.bind(fs)
  let synced = false
  const spy = spyOn(fs, 'cp').mockImplementation(async (source, dest, options) => {
    if (!synced && String(source).endsWith(path.join('skills', names[1]!))) {
      synced = true
      version = 'new'
      await syncScope(teamScope)
    }
    await copy(source, dest, options)
  })

  try {
    const { directory } = await materializeMergedSkillsDir(teamId)
    const bodies = await Promise.all(
      names.map((name) => fs.readFile(path.join(directory, name, 'SKILL.md'), 'utf8')),
    )

    expect(synced).toBe(true)
    expect(new Set(bodies)).toEqual(new Set(['old']))
  } finally {
    spy.mockRestore()
  }
})

test('a cached file that has gone missing is fetched again by the next update', async () => {
  const first = await syncScope(teamScope)

  await fs.rm(path.join(first.cacheDir, 'skills', names[0]!, 'SKILL.md'))
  const remote = store.getSkillsStore({ scope: teamScope })
  const listed = await remote.listUnderPrefix(`${teamScope}/skills/`)
  const spy = spyOn(remote, 'listUnderPrefix').mockResolvedValue(
    listed.map((object, i) => (i === 1 ? { ...object, etag: 'changed' } : object)),
  )

  try {
    const next = await syncScope(teamScope)

    expect(next.downloaded).toBe(2)
    expect(
      await fs.readFile(path.join(next.cacheDir, 'skills', names[0]!, 'SKILL.md'), 'utf8'),
    ).toBe('old')
  } finally {
    spy.mockRestore()
  }
})

test('an unreadable manifest counts as never synced and is rebuilt', async () => {
  await syncScope(teamScope)
  for (const damaged of ['', '{"scope":', 'null', '{}']) {
    await fs.writeFile(path.join(scopeDir(teamScope), '.current.json'), damaged)

    expect((await syncScope(teamScope)).downloaded).toBe(names.length)
  }
})

test('a replaced version is removed only after its grace period', async () => {
  const first = await syncScope(teamScope)

  version = 'new'
  const second = await syncScope(teamScope)

  await fs.access(first.cacheDir)
  await fs.utimes(first.cacheDir, new Date(0), new Date(0))
  version = 'newest'
  await syncScope(teamScope)

  await expect(fs.access(first.cacheDir)).rejects.toThrow()
  await fs.access(second.cacheDir)
})

test('two processes publishing at once leave a manifest that points at a whole version', async () => {
  await syncScope(teamScope)
  version = 'new'
  // A second instance of the module shares the cache directory but not the in-flight syncs.
  const specifier = './sync?second-process'
  const other = (await import(specifier)) as typeof import('./sync')
  const rename = fs.rename.bind(fs)
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let second: Promise<unknown> | undefined
  let renames = 0
  const spy = spyOn(fs, 'rename').mockImplementation(async (...args) => {
    // The first waits to publish until the second has written its manifest too.
    if (++renames === 1) {
      second = other.syncScope(teamScope)
      await held.promise
    } else {
      held.resolve()
      await release.promise
    }
    await rename(...args)
  })

  try {
    await syncScope(teamScope)
    release.resolve()
    await second
  } finally {
    spy.mockRestore()
  }
  const { directory } = await materializeMergedSkillsDir(teamId)

  expect(await fs.readFile(path.join(directory, names[0]!, 'SKILL.md'), 'utf8')).toBe('new')
})
