import { promises as fs } from 'node:fs'
import path from 'node:path'

import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'

import { config } from '@/config'
import { byCodeUnit } from '@/lib/agent/sort-order'

import { withCacheDirectories } from './cache-snapshot'
import * as inject from './inject'
import { materializeMergedSkillsDir } from './merge'
import * as store from './skills-s3'
import { getScopeCacheDir, readScopeManifest, syncScope } from './sync'

import type { SkillS3Object, SkillsS3Client } from './skills-s3'

const scope = `teams/snapshot-${String(Date.now())}`
const base = path.join(config.skillsStore.cacheDir, scope)
const names = Array.from({ length: 35 }, (_, i) => `skills/example/file-${String(i)}.txt`)
let version = 'old'
let remoteNames = [...names, 'skills/deleted/SKILL.md']
let fetch: () => Promise<Buffer> = () => Promise.resolve(Buffer.from(version))
const spies = [
  spyOn(store, 'isSkillsS3Configured').mockReturnValue(true),
  spyOn(store, 'getSkillsStore').mockReturnValue({
    listUnderPrefix: () =>
      Promise.resolve(
        remoteNames.map((name): SkillS3Object => ({
          key: `${scope}/${name}`,
          etag: version,
          size: version.length,
          lastModified: new Date(0),
        })),
      ),
    getObjectBody: () => fetch(),
  } as unknown as SkillsS3Client),
]

function deferred() {
  return Promise.withResolvers<undefined>()
}

async function contents(dir: string) {
  const files = (await fs.readdir(path.join(dir, 'skills'), { recursive: true }))
    .filter((name) => name.endsWith('.txt'))
    .toSorted(byCodeUnit)

  expect((await fs.readdir(dir, { recursive: true })).some((name) => name.endsWith('.tmp'))).toBe(
    false,
  )

  return Promise.all(files.map((name) => fs.readFile(path.join(dir, 'skills', name), 'utf8')))
}

beforeEach(() => {
  version = 'old'
  remoteNames = [...names, 'skills/deleted/SKILL.md']
  fetch = () => Promise.resolve(Buffer.from(version))
})

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

afterEach(async () => {
  await fs.rm(path.join(config.skillsStore.cacheDir, '.merged', `team-${scope.slice(6)}`), {
    recursive: true,
    force: true,
  })
  for (const name of await fs.readdir(path.dirname(base))) {
    if (name.startsWith(path.basename(base))) {
      await fs.rm(path.join(path.dirname(base), name), { recursive: true, force: true })
    }
  }
})

test('readers keep complete versions during sync, publication, failure and stale cleanup', async () => {
  // Start with a legacy cache to exercise migration without changing its live files.
  await fs.mkdir(path.join(base, 'skills/example'), { recursive: true })
  for (const name of names) await fs.writeFile(path.join(base, name), 'old')
  await fs.mkdir(path.join(base, 'skills/deleted'), { recursive: true })
  await fs.writeFile(path.join(base, 'skills/deleted/SKILL.md'), 'old')
  await fs.writeFile(
    path.join(base, '.manifest.json'),
    JSON.stringify({
      scope,
      syncedAt: 'legacy',
      objects: Object.fromEntries(
        remoteNames.map((name) => [
          name,
          {
            etag: 'old',
            size: 3,
            lastModified: new Date(0).toISOString(),
          },
        ]),
      ),
    }),
  )
  const oldDir = getScopeCacheDir(scope)
  const oldManifest = await readScopeManifest(scope)
  const reachedSecondBatch = deferred()
  const release = deferred()
  let downloads = 0

  version = 'new'
  remoteNames.splice(0, remoteNames.length, ...names, 'skills/added/SKILL.md')
  fetch = async () => {
    if (++downloads > 16) {
      reachedSecondBatch.resolve(undefined)
      await release.promise
    }

    return Buffer.from(version)
  }
  const syncing = syncScope(scope)

  try {
    await reachedSecondBatch.promise
    // At least one full batch has been written, while another is paused.
    expect(await contents(getScopeCacheDir(scope))).toEqual(names.map(() => 'old'))
    expect(await readScopeManifest(scope)).toEqual(oldManifest)
    // Also start a multi-file read before publication and finish it afterwards.
    expect(await fs.readFile(path.join(oldDir, names[0]!), 'utf8')).toBe('old')
  } finally {
    release.resolve(undefined)
    await syncing
  }
  const result = await syncing
  const newDir = getScopeCacheDir(scope)

  expect(newDir).not.toBe(oldDir)
  expect(result.cacheDir).toBe(newDir)
  expect(result.deleted).toBe(1)
  expect(await contents(newDir)).toEqual(names.map(() => 'new'))
  expect(await contents(oldDir)).toEqual(names.map(() => 'old'))
  await expect(fs.access(path.join(newDir, 'skills/deleted'))).rejects.toThrow()
  expect(await fs.readFile(path.join(newDir, 'skills/added/SKILL.md'), 'utf8')).toBe('new')
  const manifest = await readScopeManifest(scope)

  expect(Object.keys(manifest!.objects).toSorted(byCodeUnit)).toEqual(
    remoteNames.toSorted(byCodeUnit),
  )
  expect(manifest!.objects[names[0]!]!.etag).toBe('new')
  expect(manifest!.syncedAt).not.toBe('legacy')
  expect((await syncScope(scope)).downloaded).toBe(0)
  expect(getScopeCacheDir(scope)).toBe(newDir)

  const stale = `${base}.version-stale`
  const stalePointer = `${stale}.tmp`

  await fs.mkdir(stale)
  await fs.writeFile(stalePointer, 'interrupted pointer write')
  await fs.utimes(stale, new Date(0), new Date(0))
  await fs.utimes(stalePointer, new Date(0), new Date(0))
  version = 'bad'
  downloads = 0
  fetch = () => {
    if (++downloads > 16) return Promise.reject(new Error('download failed'))

    return Promise.resolve(Buffer.from('bad'))
  }
  await expect(syncScope(scope)).rejects.toThrow('download failed')
  expect(getScopeCacheDir(scope)).toBe(newDir)
  expect(await contents(newDir)).toEqual(names.map(() => 'new'))
  expect(await readScopeManifest(scope)).toEqual(manifest)
  await expect(fs.access(stale)).rejects.toThrow()
  await expect(fs.access(stalePointer)).rejects.toThrow()
  // Publish again, then age the retired tree while its reader is still active.
  await withCacheDirectories([newDir], async () => {
    fetch = () => Promise.resolve(Buffer.from(version))
    await syncScope(scope)
    await fs.utimes(newDir, new Date(0), new Date(0))
    await syncScope(scope)
    expect(await contents(newDir)).toEqual(names.map(() => 'new'))
  })
  await syncScope(scope)
  await expect(fs.access(newDir)).rejects.toThrow()
  const latestDir = getScopeCacheDir(scope)
  const siblings = (await fs.readdir(path.dirname(base))).filter((name) =>
    name.startsWith(path.basename(base)),
  )

  expect(siblings.toSorted(byCodeUnit)).toEqual(
    [path.basename(base), path.basename(latestDir), `${path.basename(base)}.current`].toSorted(
      byCodeUnit,
    ),
  )
})

test('a merge uses the same captured scope for its manifest fingerprint and all copied files', async () => {
  remoteNames.push('skills/example/SKILL.md')
  await syncScope(scope)
  const oldManifest = await readScopeManifest(scope)
  const builtin = `${base}.builtin`

  await fs.mkdir(path.join(builtin, 'fixture'), { recursive: true })
  await fs.writeFile(path.join(builtin, 'fixture/SKILL.md'), '# fixture')
  const builtinSpy = spyOn(inject, 'getBuiltinSkillsDirectory').mockReturnValue(builtin)
  const copying = deferred()
  const release = deferred()
  const copy = fs.cp.bind(fs)
  const copySpy = spyOn(fs, 'cp').mockImplementation(async (src, dest, options) => {
    if (src === path.join(builtin, 'fixture')) {
      copying.resolve(undefined)
      await release.promise
    }
    await copy(src, dest, options)
  })
  const merging = materializeMergedSkillsDir(scope.slice(6))

  try {
    await copying.promise
    version = 'new'
    await syncScope(scope)
  } finally {
    release.resolve(undefined)
  }
  try {
    const merged = await merging
    const files = await Promise.all(
      names.map((name) => fs.readFile(path.join(merged.directory, name.slice(7)), 'utf8')),
    )

    expect(files).toEqual(names.map(() => 'old'))
    const fingerprint = JSON.parse(
      await fs.readFile(path.join(merged.directory, '.merge-fingerprint'), 'utf8'),
    )

    expect(fingerprint.team).toBe(oldManifest?.syncedAt)
    expect((await readScopeManifest(scope))?.syncedAt).not.toBe(fingerprint.team)
  } finally {
    copySpy.mockRestore()
    builtinSpy.mockRestore()
  }
})

test('an unchanged legacy cache is migrated without retaining abandoned temporary files or ghost dirs', async () => {
  await syncScope(scope)
  await fs.cp(getScopeCacheDir(scope), base, { recursive: true })
  await fs.unlink(`${base}.current`)
  await fs.writeFile(path.join(base, 'skills/example/SKILL.md.tmp'), 'interrupted')
  await fs.mkdir(path.join(base, 'skills/ghost/empty'), { recursive: true })
  const result = await syncScope(scope)

  expect(result.downloaded).toBe(0)
  expect(result.skipped).toBe(remoteNames.length)
  expect(result.cacheDir).not.toBe(base)
  expect(await contents(result.cacheDir)).toEqual(names.map(() => 'old'))
  await expect(fs.access(path.join(result.cacheDir, 'skills/ghost'))).rejects.toThrow()
})
