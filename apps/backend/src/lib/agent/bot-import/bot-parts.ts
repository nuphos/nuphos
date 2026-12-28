// What an imported Bot gets beside its instructions: memories, skills and a picture.
import { createHash } from 'node:crypto'

import { getConversationBySessionId, updateBotSelf } from '@/lib/agent/db'
import { getMemoryProvider } from '@/lib/agent/memory-slots'
import {
  deleteSkillByName,
  personalSkillsScope,
  putSkillObjects,
  skillPackageEtags,
} from '@/lib/agent/skill-store/service'
import { AppError } from '@/lib/errors'
import { deleteUserAvatars, storeAvatar } from '@/lib/identity/avatar-upload'
import { hostedAvatarOwner } from '@/lib/identity/avatar-url'
import { teamCapabilities } from '@/lib/team-encryption'

import type { BotBundleArchive } from './archive'
import type { ImportBatch, ImportItem } from './batch'
import type { ImportedBot } from './manifest'
import type { ImportUndo } from './undo'

export async function saveFacts(
  batch: ImportBatch,
  item: ImportItem,
  memories: string[],
  undo: ImportUndo,
) {
  // An end-to-end encrypted team's Bots run with memory off, so it keeps none of their memories (#7147).
  if (!memories.length || !(await teamCapabilities(batch.teamId)).memory) return
  const records = getMemoryProvider('native')?.records

  if (!records?.importFacts) throw new Error('Private memory import is unavailable')
  const added = await records.importFacts({
    userId: batch.userId,
    teamId: batch.teamId,
    conversationId: item.sessionId,
    facts: memories,
  })

  undo.add(async () => records.removeImportedFacts?.(batch.userId, added))
}

export async function saveSkills(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot,
  archive: BotBundleArchive,
  undo: ImportUndo,
) {
  const scope = personalSkillsScope(batch.teamId, batch.userId)
  const context = {
    actor: { userId: batch.userId, source: 'import', conversationId: item.sessionId },
  } as const

  for (const skill of source.skills) {
    // Namespaced packages never replace an unrelated personal or team skill.
    const suffix = createHash('sha256')
      .update(`${batch.digest}:${source.key}:${skill.key}`)
      .digest('hex')
      .slice(0, 12)
    const name = `import-${skill.key.slice(0, 32)}-${suffix}`
    const prefix = `${skill.directory}/`
    // What an earlier apply stored stays as it is, with any edit made since.
    const stored = await skillPackageEtags(scope, name)
    const isNew = Object.keys(stored).length === 0
    const writes = [...archive.files]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        key: `skills/${name}/${path.slice(prefix.length)}`,
        body: Buffer.from(bytes),
        contentType: null,
      }))
      .filter(({ key }) => !(key in stored))

    if (!writes.length) continue
    undo.add(async () => {
      if (!isNew) return
      try {
        await deleteSkillByName(scope, name, context)
      } catch (error) {
        // The write itself was what failed, so there is nothing to remove.
        if (!(error instanceof AppError && error.status === 404)) throw error
      }
    })
    await putSkillObjects(scope, writes, context)
  }
}

export async function saveAvatar(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot,
  archive: BotBundleArchive,
  undo: ImportUndo,
) {
  if (!source.avatar) return
  const bytes = archive.files.get(source.avatar)
  const bot = await getConversationBySessionId(item.sessionId)

  if (!bytes || !bot?._id || bot.userId !== batch.userId || bot.teamId !== batch.teamId)
    throw new Error('Bot avatar destination not found')
  const id = bot._id.toHexString()

  // A photo it already wears is from an earlier apply, or its owner's own choice.
  if (hostedAvatarOwner(bot.avatar ?? '') === id) return
  undo.add(async () => {
    await deleteUserAvatars(id)
    await updateBotSelf(item.sessionId, batch.userId, batch.teamId, { avatar: bot.avatar })
  })
  const avatar = await storeAvatar(id, bytes)

  if (!(await updateBotSelf(item.sessionId, batch.userId, batch.teamId, { avatar }, 'bot_import')))
    throw new Error('Bot avatar could not be saved')
}
