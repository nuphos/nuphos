import { promises as fs } from 'node:fs'
import path from 'node:path'

import { config } from '@/config'
import { mapPool } from '@/lib/concurrency'
import { AppError } from '@/lib/errors'

import { safeJoinUnder } from './safe-path'
import { normalizeSkillScope, s3KeyToCacheRelativePath, skillScopeS3Prefix } from './scope'
import { getSkillsStore, isSkillsS3Configured } from './skills-s3'
import { watchSync } from './watch'

import type { SkillS3Object } from './skills-s3'

// Names the tree readers use and what is in it. Replacing this file publishes a sync.
const MANIFEST_FILE = '.current.json'
const VERSION_PREFIX = '.v-'
const REPLACED_TREE_GRACE_MS = 10 * 60_000 // lets readers of a replaced tree finish

type ManifestEntry = {
  etag: string
  size: number
  lastModified: string | null
}

type ScopeManifest = {
  scope: string
  version: string
  syncedAt: string
  objects: Record<string, ManifestEntry>
}

export type ScopeCache = { dir: string; revision: string | null }

export type SkillSyncResult = {
  scope: string
  cacheDir: string
  downloaded: number
  deleted: number
  skipped: number
  totalBytes: number
}

export function isSkillsStoreConfigured(): boolean {
  return isSkillsS3Configured()
}

export function getSkillsCacheRoot(): string {
  return config.skillsStore.cacheDir
}

/** Local directory holding synced objects for a scope (e.g. .../cache/global). */
export function getScopeCacheDir(scope: string): string {
  const normalized = normalizeSkillScope(scope)
  const segments = normalized.split('/')

  return safeJoinUnder(getSkillsCacheRoot(), path.join(...segments))
}

function manifestPath(scopeDir: string): string {
  return safeJoinUnder(scopeDir, MANIFEST_FILE)
}

/**
 * The tree a scope's readers use now, and the sync that made it. A tree is never written
 * once published, so read this once and take every file from `dir`.
 */
export async function readScopeCache(scope: string): Promise<ScopeCache> {
  const normalized = normalizeSkillScope(scope)
  const scopeDir = getScopeCacheDir(normalized)
  const manifest = await readManifest(scopeDir, normalized)

  return {
    dir: manifest ? safeJoinUnder(scopeDir, manifest.version) : scopeDir,
    revision: manifest?.syncedAt ?? null,
  }
}

/** Revision token for merge cache invalidation; null when scope was never synced. */
export async function getScopeSyncRevision(scope: string): Promise<string | null> {
  return (await readScopeCache(scope)).revision
}

async function readManifest(scopeDir: string, scope: string): Promise<ScopeManifest | null> {
  try {
    const raw = await fs.readFile(manifestPath(scopeDir), 'utf8')
    const parsed = JSON.parse(raw) as ScopeManifest | null

    // An unusable manifest counts as never synced, so the next sync rebuilds the scope.
    if (
      parsed?.scope !== scope ||
      !/^\.(v-\w+)?$/u.test(parsed.version) ||
      !parsed.objects ||
      typeof parsed.objects !== 'object'
    ) {
      return null
    }

    return parsed
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (err instanceof SyntaxError) return null
    throw err
  }
}

async function writeManifest(scopeDir: string, manifest: ScopeManifest): Promise<void> {
  await fs.mkdir(scopeDir, { recursive: true })
  // In its own version directory: processes sharing a cache never write the same file.
  const tmp = safeJoinUnder(scopeDir, path.join(manifest.version, MANIFEST_FILE))
  const dest = manifestPath(scopeDir)

  await fs.writeFile(tmp, JSON.stringify(manifest, null, 2), 'utf8')
  await fs.rename(tmp, dest)
}

function needsDownload(
  relPath: string,
  obj: SkillS3Object,
  previous: ScopeManifest | null,
): boolean {
  const prior = previous?.objects[relPath]

  if (!prior) return true

  return prior.etag !== obj.etag || prior.size !== obj.size
}

/** Removes the trees under `root` that were replaced longer than the grace period ago. */
export async function removeReplacedTrees(root: string, keep: string, prefix = ''): Promise<void> {
  const cutoff = Date.now() - REPLACED_TREE_GRACE_MS

  for (const name of await fs.readdir(root)) {
    const dir = safeJoinUnder(root, name)

    if (dir === keep || !name.startsWith(prefix)) continue
    const stat = await fs.stat(dir).catch(() => null)

    if (stat && stat.mtimeMs < cutoff) await fs.rm(dir, { recursive: true, force: true })
  }
}

async function copyCached(source: string, dest: string): Promise<boolean> {
  try {
    await fs.copyFile(source, dest)

    return true
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

/** How many skill objects a sync fetches at once. One at a time, a cold cache took 15–30s. */
const DOWNLOAD_CONCURRENCY = 16

/** How long a request waits for a sync of a scope it has cached. A runtime gives its request 5s. */
export const SYNC_WAIT_MS = 3_000

/** One sync per scope at a time: concurrent requests on a cold pod share it. */
const syncing = new Map<string, Promise<SkillSyncResult>>()

export async function syncScope(scope: string): Promise<SkillSyncResult> {
  if (!isSkillsStoreConfigured()) {
    throw new AppError(
      503,
      'skills_store_unconfigured',
      'Skills store is not configured on this server',
    )
  }

  const normalized = normalizeSkillScope(scope)
  let running = syncing.get(normalized)

  if (!running) {
    running = watchSync(normalized, SYNC_WAIT_MS, (signal) => runSync(normalized, signal)).finally(
      () => syncing.delete(normalized),
    )
    syncing.set(normalized, running)
  }

  return running
}

async function runSync(normalized: string, signal: AbortSignal): Promise<SkillSyncResult> {
  const scopeDir = getScopeCacheDir(normalized)
  const s3 = getSkillsStore({ scope: normalized })
  const prefix = skillScopeS3Prefix(normalized)

  const remoteObjects = await s3.listUnderPrefix(prefix, signal)
  const previous = await readManifest(scopeDir, normalized)

  let downloaded = 0
  let skipped = 0
  let totalBytes = 0
  const nextObjects: Record<string, ManifestEntry> = {}
  const toSync = remoteObjects.map((obj) => {
    const relPath = s3KeyToCacheRelativePath(normalized, obj.key)

    nextObjects[relPath] = {
      etag: obj.etag,
      size: obj.size,
      lastModified: obj.lastModified?.toISOString() ?? null,
    }

    return { obj, relPath, changed: needsDownload(relPath, obj, previous) }
  })
  const deleted = Object.keys(previous?.objects ?? {}).filter(
    (relPath) => !Object.hasOwn(nextObjects, relPath),
  ).length
  const previousDir = previous ? safeJoinUnder(scopeDir, previous.version) : null

  if (previousDir && deleted === 0 && toSync.every((entry) => !entry.changed)) {
    return {
      scope: normalized,
      cacheDir: previousDir,
      downloaded,
      deleted,
      skipped: toSync.length,
      totalBytes: remoteObjects.reduce((total, obj) => total + obj.size, 0),
    }
  }

  // Build the whole version beside the one being read: a reader never sees half of a sync.
  await fs.mkdir(scopeDir, { recursive: true })
  const staging = await fs.mkdtemp(path.join(scopeDir, VERSION_PREFIX))
  let published = false

  try {
    await mapPool(toSync, DOWNLOAD_CONCURRENCY, async ({ obj, relPath, changed }) => {
      const dest = safeJoinUnder(staging, relPath)

      await fs.mkdir(path.dirname(dest), { recursive: true })
      // A cached file that has gone missing is fetched again.
      if (
        !changed &&
        previousDir &&
        (await copyCached(safeJoinUnder(previousDir, relPath), dest))
      ) {
        skipped += 1
        totalBytes += obj.size

        return
      }
      const body = await s3.getObjectBody(obj.key, { signal })

      await fs.writeFile(dest, body)
      downloaded += 1
      totalBytes += body.byteLength
    })
    await writeManifest(scopeDir, {
      scope: normalized,
      version: path.basename(staging),
      syncedAt: new Date().toISOString(),
      objects: nextObjects,
    })
    published = true
  } finally {
    if (!published) await fs.rm(staging, { recursive: true, force: true })
  }

  try {
    const now = new Date()

    // The grace period starts when a tree is replaced, not when it was built.
    if (previousDir) await fs.utimes(previousDir, now, now)
    // Also takes what a killed process left. A build in another process sharing this cache
    // is far younger than the grace period.
    await removeReplacedTrees(scopeDir, staging, VERSION_PREFIX)
  } catch (err: unknown) {
    console.warn(`[skills] cleanup of old ${normalized} versions failed`, err)
  }

  return { scope: normalized, cacheDir: staging, downloaded, deleted, skipped, totalBytes }
}
