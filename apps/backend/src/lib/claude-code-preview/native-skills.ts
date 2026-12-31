import { createHash } from 'node:crypto'

import { config } from '@/config'
import { collectSkillFiles } from '@/lib/agent/skill-store/inject'
import { mergedSkillsFingerprint, resolveSkillsDirectory } from '@/lib/agent/skill-store/merge'
import { refreshScope } from '@/lib/agent/skill-store/refresh'
import { safeJoinUnder } from '@/lib/agent/skill-store/safe-path'
import { botSkillsScope, personalSkillsScope } from '@/lib/agent/skill-store/service'
import {
  getScopeCacheDir,
  getScopeSyncRevision,
  isSkillsStoreConfigured,
  syncScope,
} from '@/lib/agent/skill-store/sync'
import { byCodeUnit } from '@/lib/agent/sort-order'
import { AppError } from '@/lib/errors'

export type NativeSkillFile = {
  path: string
  contentBase64: string
  executable: boolean
}

const MAX_RUNTIME_SKILL_FILES = 2_000
const MAX_RUNTIME_SKILL_BYTES = 32 * 1024 * 1024

export function nativeSkillFiles(files: { relPath: string; content: Buffer }[]): NativeSkillFile[] {
  const selected = files.filter((file) => {
    const root = file.relPath.split('/', 1)[0]

    // `plan` collides with Claude Code's /plan UI command. `knowledge-base`
    // only answers where the deployment set RAG_API_KEY, and `monid` where it
    // set MONID_API_KEY.
    return (
      root !== 'plan' &&
      (root !== 'knowledge-base' || !!config.agent.ragApiKey) &&
      (root !== 'monid' || !!config.monid.apiKey)
    )
  })
  const totalBytes = selected.reduce((total, file) => total + file.content.byteLength, 0)

  if (selected.length > MAX_RUNTIME_SKILL_FILES || totalBytes > MAX_RUNTIME_SKILL_BYTES) {
    throw new AppError(
      413,
      'runtime_skills_too_large',
      'Merged native skills exceed the runtime sync limit',
    )
  }

  return selected.map((file) => ({
    path: file.relPath,
    contentBase64: file.content.toString('base64'),
    executable: file.relPath.includes('/scripts/'),
  }))
}

function revisionOf(files: NativeSkillFile[]): string {
  const hash = createHash('sha256')

  for (const file of files) {
    hash.update(file.path)
    hash.update('\0')
    hash.update(file.contentBase64)
    hash.update('\0')
  }

  return hash.digest('hex')
}

export type NativeSkillBundle = { revision: string; files: NativeSkillFile[] }

/**
 * A bundle's revision, and its contents on demand. Reading and hashing a tree
 * takes seconds while a runtime already holds it almost every time, so the
 * revision is remembered against the sync state of the tree's inputs and a
 * runtime that holds it is answered without reading a file.
 */
export type SkillBundle = { revision: string; read: () => Promise<NativeSkillBundle> }

const revisions = new Map<string, { inputs: string; revision: string }>()
const reading = new Map<string, Promise<NativeSkillBundle>>()

async function bundleOf(key: string, inputs: string, directory: string): Promise<SkillBundle> {
  const readTree = async () => {
    const files = nativeSkillFiles(await collectSkillFiles(directory)).toSorted((a, b) =>
      byCodeUnit(a.path, b.path),
    )
    const bundle = { revision: revisionOf(files), files }

    revisions.set(key, { inputs, revision: bundle.revision })

    return bundle
  }
  // Every runtime of a team asks at once after a change: they share one read of the tree.
  const read = () => {
    const id = JSON.stringify([key, inputs])
    let running = reading.get(id)

    if (!running) {
      running = readTree().finally(() => reading.delete(id))
      reading.set(id, running)
    }

    return running
  }
  const known = revisions.get(key)

  if (known?.inputs === inputs) return { revision: known.revision, read }
  const bundle = await read()

  return { revision: bundle.revision, read: () => Promise.resolve(bundle) }
}

/**
 * The complete merged builtin/global/team skill tree for Claude Code's native
 * discovery, less the skills `nativeSkillFiles` omits.
 */
export async function nativeSkillBundle(teamId: string): Promise<SkillBundle> {
  const directory = await resolveSkillsDirectory(teamId)
  // The fingerprint the tree on disk records, taken before its files are read: a rebuild
  // that lands in between makes the next request read again instead of freezing old
  // content. Taking it before the sync instead keyed a freshly synced tree by the inputs
  // it replaced, so the next request read the whole tree again.
  const inputs = await mergedSkillsFingerprint(directory)

  return bundleOf(`team:${teamId}`, inputs, directory)
}

/**
 * One member's personal skills in one team, on their own. The runtime installs
 * them in the conversation's directory, beside the shared team tree rather than
 * in it, so they reach only the turns that member starts. The skills that belong to
 * `botSessionId` come with them, and win over a personal skill of the same name.
 */
export async function personalSkillBundle(
  teamId: string,
  userId: string,
  botSessionId?: string,
): Promise<SkillBundle> {
  const [personal, own] = await Promise.all([
    scopeBundle(personalSkillsScope(teamId, userId)),
    botSessionId ? botSkillBundle(teamId, userId, botSessionId) : null,
  ])

  // Most Bots have no skills of their own, and then hold the personal bundle as it is.
  if (!own) return personal
  const read = async () => {
    const [mine, its] = [await personal.read(), await own.read()]
    const skillOf = (file: NativeSkillFile) => file.path.split('/', 1)[0]
    const taken = new Set(its.files.map(skillOf))
    const files = [...mine.files.filter((file) => !taken.has(skillOf(file))), ...its.files]

    return {
      revision: both(mine.revision, its.revision),
      files: files.toSorted((a, b) => byCodeUnit(a.path, b.path)),
    }
  }

  return { revision: both(personal.revision, own.revision), read }
}

/**
 * The skills that belong to `botSessionId`, or null when it has none. With `maxWaitMs`, the
 * cached ones when storage takes longer than that, or null when no sync has finished yet: the
 * cache can then hold only some of them.
 */
export async function botSkillBundle(
  teamId: string,
  userId: string,
  botSessionId: string,
  maxWaitMs?: number,
): Promise<SkillBundle | null> {
  const scope = botSkillsScope(teamId, userId, botSessionId)

  await syncWithin(scope, maxWaitMs)
  if (maxWaitMs !== undefined && isSkillsStoreConfigured()) {
    if ((await getScopeSyncRevision(scope)) === null) return null
  }
  const own = await cachedBundle(scope)

  return own.revision === revisionOf([]) ? null : own
}

const both = (personal: string, own: string) =>
  createHash('sha256').update(`${personal}:${own}`).digest('hex')

async function scopeBundle(scope: string): Promise<SkillBundle> {
  await syncWithin(scope)

  return cachedBundle(scope)
}

async function syncWithin(scope: string, maxWaitMs?: number): Promise<void> {
  if (!isSkillsStoreConfigured()) return
  try {
    // With `maxWaitMs` the caller does not wait for a first sync either. The sync goes on
    // after the wait, and the race also takes its later failure.
    await (maxWaitMs === undefined
      ? refreshScope(scope)
      : Promise.race([syncScope(scope), Bun.sleep(maxWaitMs)]))
  } catch {
    // Serve the last cached revision when the store is transiently unavailable.
  }
}

async function cachedBundle(scope: string): Promise<SkillBundle> {
  return bundleOf(
    `personal:${scope}`,
    String(await getScopeSyncRevision(scope)),
    safeJoinUnder(getScopeCacheDir(scope), 'skills'),
  )
}
