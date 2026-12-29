// What an import leaves in a real MongoDB once it is over: ids, choices and states, and none of
// what the file said. Uploading the same file again brings the rest back.
// Runs when TEST_MONGODB_URI is set, with MONGODB_URI pointing at the same server.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'
import { ObjectId } from 'mongodb'

import { closeDb, connectDb, db } from '@/lib/db'

import { applyImportBatch } from './batch'
import { cleanupExpiredBotImports } from './cleanup'
import {
  botImportPreview,
  claimBotImport,
  discardBotImport,
  getBotImport,
  stageBotBundle,
} from './store'

import type { ImportOperations } from './batch'

const SECRET = 'synthetic-private-text'
const routine = { key: 'daily', name: `Daily ${SECRET}`, prompt: SECRET, timeZone: 'UTC' }
const bot = (key: string) => ({
  key,
  name: `${key} ${SECRET}`,
  instructions: `Instructions ${SECRET}`,
  memories: [`Memory ${SECRET}`],
  schedules: [{ ...routine, schedule: { kind: 'cron', expression: '0 8 * * *' } }],
  manualTasks: [{ name: `Task ${SECRET}`, prompt: SECRET, reason: SECRET }],
  files: [{ path: `files/${SECRET}.txt`, destination: `${SECRET}.txt` }],
})
const bytes = zipSync(
  {
    'manifest.json': strToU8(
      JSON.stringify({
        format: 'nuphos-bot-bundle',
        version: 1,
        source: { application: 'grok-bot', exportedAt: '2026-11-11T00:00:00Z' },
        bots: [bot('research'), bot('writer')],
        chats: [
          {
            key: 'desk',
            name: SECRET,
            instructions: SECRET,
            members: ['research'],
            lead: 'research',
          },
        ],
      }),
    ),
    [`files/${SECRET}.txt`]: strToU8(SECRET),
  },
  { level: 0 },
)
const selection = { botKeys: ['research', 'writer'], chatKeys: ['desk'], enableSchedules: false }

let owner = { userId: '', teamId: '', runtimeId: 'computer', agentRuntime: 'codex' }
let made: string[] = []
let broken = true

const rows = () => db().collection<{ _id: string }>('agent_bot_imports')
const files = () => db().collection('agent_bot_import_files.files')
/** Everything the database still holds of this owner's imports. */
const kept = async () => JSON.stringify(await rows().find({ userId: owner.userId }).toArray())
const expire = () =>
  rows().updateMany({ userId: owner.userId }, { $set: { expiresAt: new Date(Date.now() - 1) } })

/** Applies as the route does, over Bots that only note what they were made from. */
async function apply(id: string) {
  const claimed = await claimBotImport(id, owner)
  const operations: ImportOperations = {
    checkAccess: async () => {},
    save: claimed.save,
    bot: async (source, item) => {
      item.deliveredFiles = source.files.map((file) => file.path)
      item.deliveredCount = source.files.length
      if (item.key === 'writer' && broken) throw new Error('offline')
      made.push(`${item.sessionId}: ${source.instructions}`)

      return source.manualTasks.map((task) => `${task.name}: ${task.reason}`)
    },
    chat: async (source, item) => {
      made.push(`${item.sessionId}: ${source.instructions}`)

      return []
    },
  }

  await claimed.select(selection)
  await applyImportBatch(claimed.batch, owner, selection, operations)
  await claimed.release()

  return claimed
}

describe.skipIf(!process.env.TEST_MONGODB_URI)('Bot import cleanup on MongoDB', () => {
  beforeAll(connectDb)
  beforeEach(() => {
    owner = { ...owner, userId: new ObjectId().toHexString(), teamId: new ObjectId().toHexString() }
    made = []
    broken = true
  })
  afterEach(async () => {
    await expire()
    await cleanupExpiredBotImports()
    await rows().deleteMany({ userId: owner.userId })
  })
  afterAll(closeDb)

  test('a preview nobody imported keeps nothing the file said', async () => {
    const { id } = await stageBotBundle(owner, bytes)

    await cleanupExpiredBotImports()
    expect(await kept()).toContain(SECRET)
    await expire()
    await cleanupExpiredBotImports()

    expect(await kept()).toContain(id)
    expect(await kept()).not.toContain(SECRET)
    expect(await files().countDocuments({ 'metadata.batchId': id })).toBe(0)
  })

  test('a discarded preview keeps nothing the file said', async () => {
    const { id } = await stageBotBundle(owner, bytes)

    await discardBotImport(id, owner)
    await cleanupExpiredBotImports()

    expect(await kept()).not.toContain(SECRET)
  })

  test('an import with applied and failed items keeps its ids, states and choices only', async () => {
    const { id, items, digest } = await stageBotBundle(owner, bytes)

    await apply(id)
    expect(await kept()).toContain(SECRET)
    await expire()
    await cleanupExpiredBotImports()

    expect(await kept()).not.toContain(SECRET)
    // What the results screen reads: which item it is, how it went, and the chat it opens.
    const seen = botImportPreview(await getBotImport(id, owner))

    expect(seen).toMatchObject({ id, digest, selection, running: false })
    expect(seen.items.map((item) => item.state)).toEqual(['applied', 'failed', 'applied'])
    expect(seen.items.map((item) => item.sessionId)).toEqual(items.map((item) => item.sessionId))
    expect(seen.items[0]?.privateChatId).toBe(items[0]?.privateChatId)
    expect(seen.items[1]?.error).toContain('Retry')
    expect(seen.manifest.bots.map((one) => one.name)).toEqual(['research', 'writer'])
    expect(seen.manifest.chats.map((one) => one.name)).toEqual(['desk'])
  })

  test('the same file again finishes what failed and makes nothing twice', async () => {
    const first = await stageBotBundle(owner, bytes)

    await apply(first.id)
    await expire()
    await cleanupExpiredBotImports()
    made = []
    broken = false
    const again = await stageBotBundle(owner, bytes)

    expect(again.id).toBe(first.id)
    expect(again.manifest).toEqual(first.manifest)
    expect(again.items[1]?.deliveredCount).toBe(1)
    await apply(first.id)

    // The failed Bot, whole, under the id it had; the applied Bot and chat stay as they are.
    expect(made).toEqual([`${first.items[1]!.sessionId}: Instructions ${SECRET}`])
    await apply(first.id)
    expect(made).toHaveLength(1)
    await expire()
    await cleanupExpiredBotImports()
    expect(await kept()).not.toContain(SECRET)
    expect(await files().countDocuments({ 'metadata.batchId': first.id })).toBe(0)
  })

  test('a cleaned row that an older backend renewed gets its content back', async () => {
    const { id, manifest } = await stageBotBundle(owner, bytes)

    // A cleaned row, with the new expiry and ZIP an older backend gives it.
    await rows().updateOne(
      { _id: id },
      { $set: { hasContent: false, 'manifest.bots': [], 'manifest.chats': [] } },
    )
    const again = await stageBotBundle(owner, bytes)

    expect(again).toMatchObject({ id, manifest, hasContent: true })
    expect(await files().countDocuments({ 'metadata.batchId': id })).toBe(1)
  })

  test('what an apply saves after its lease lapsed goes with the next cleanup', async () => {
    const { id } = await stageBotBundle(owner, bytes)
    const { batch, save } = await claimBotImport(id, owner)

    await rows().updateOne({ _id: id }, { $set: { leaseUntil: new Date(Date.now() - 1) } })
    await expire()
    await cleanupExpiredBotImports()
    await save({ ...batch.items[0]!, state: 'applied', warnings: [SECRET] })
    expect(botImportPreview(await getBotImport(id, owner)).manifest.bots[0]?.name).toBe('research')
    expect(await kept()).toContain(SECRET)
    await rows().updateOne({ _id: id }, { $set: { leaseUntil: new Date(Date.now() - 1) } })
    await cleanupExpiredBotImports()

    expect(await kept()).not.toContain(SECRET)
    expect((await getBotImport(id, owner)).items[0]?.state).toBe('applied')
  })

  test('an apply that outlasts the preview keeps its content and finishes', async () => {
    const { id } = await stageBotBundle(owner, bytes)
    const { batch, select, save, release } = await claimBotImport(id, owner)
    const operations: ImportOperations = {
      // Before each item, the preview has expired and the cleanup runs.
      checkAccess: async () => {
        await expire()
        await cleanupExpiredBotImports()
        expect((await getBotImport(id, owner)).manifest).toEqual(batch.manifest)
      },
      save,
      bot: async (source) => source.manualTasks.map((task) => task.prompt),
      chat: async () => [],
    }

    await select(selection)
    await applyImportBatch(batch, owner, selection, operations)
    const { items } = await getBotImport(id, owner)

    expect(items.map((item) => item.state)).toEqual(['applied', 'applied', 'applied'])
    expect(items[0]?.warnings).toEqual([SECRET])
    await release()
  })

  test('a failed import keeps its content for as long as it can be retried', async () => {
    const { id, manifest } = await stageBotBundle(owner, bytes)

    await apply(id)
    await cleanupExpiredBotImports()
    expect((await getBotImport(id, owner)).manifest).toEqual(manifest)
    expect(await files().countDocuments({ 'metadata.batchId': id })).toBe(1)
    made = []
    broken = false
    await apply(id)

    expect(made).toHaveLength(1)
    expect(made[0]).toContain(`Instructions ${SECRET}`)
    expect((await getBotImport(id, owner)).items[1]?.state).toBe('applied')
  })

  test('a row from before this cleanup existed loses its ZIP and nothing else', async () => {
    const { id } = await stageBotBundle(owner, bytes)

    await rows().updateOne({ _id: id }, { $unset: { hasContent: '' } })
    const { manifest, items } = await getBotImport(id, owner)

    await expire()
    await cleanupExpiredBotImports()
    expect(await getBotImport(id, owner)).toMatchObject({ manifest, items, stagedRemoved: true })
    expect(await files().countDocuments({ 'metadata.batchId': id })).toBe(0)

    // The same file again renews the row, which stays one from before.
    await stageBotBundle(owner, bytes)
    await expire()
    await cleanupExpiredBotImports()
    expect((await getBotImport(id, owner)).manifest).toEqual(manifest)
    expect(await files().countDocuments({ 'metadata.batchId': id })).toBe(0)
  })
})
