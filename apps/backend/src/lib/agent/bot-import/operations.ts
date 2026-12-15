import { createHash } from 'node:crypto'

import { createBot } from '@/lib/agent/bots'
import {
  agentConversations,
  getConversationBySessionId,
  updateBotSelf,
  upsertConversationShell,
} from '@/lib/agent/db'
import { addChannelAgent } from '@/lib/agent/db/channels'
import { getMemoryProvider } from '@/lib/agent/memory-slots'
import { personalSkillsScope, putSkillObjects } from '@/lib/agent/skill-store/service'
import { requireRuntimeInstance } from '@/lib/claude-code-preview/runtime-catalog'
import { isOpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'
import { AppError } from '@/lib/errors'
import { storeAvatar } from '@/lib/identity/avatar-upload'
import { teamCapabilities } from '@/lib/team-encryption'

import { ImportScheduleFailure } from './batch'
import { importedFileReferences, importBotFiles } from './files'
import { startFirstTurn } from './first-turn'
import { triggerKind, waitingRoutineFact, waitsForConnection } from './routine-trigger'
import { saveTemplateOrigin } from './template-origin'

import type { BotBundleArchive } from './archive'
import type { ImportBatch, ImportItem, ImportOperations, ImportOwner } from './batch'
import type { ImportedBot, ImportedChat } from './manifest'
import type { CreatedTrigger } from '@/lib/agent/message-created-triggers'

export async function checkImportDestination(owner: ImportOwner) {
  const runtime = await requireRuntimeInstance(owner.teamId, owner.runtimeId, owner.userId)

  // A Bot is only recorded against its runtime, so one that is paused or offline takes it too;
  // its workspace files need the runtime up, which the preview checks when there are any.
  if (runtime.status !== 'active' || runtime.provider !== owner.agentRuntime)
    throw new AppError(
      409,
      'import_destination_unavailable',
      'The selected agent is not currently available',
    )
  if (!isOpenAbProvider(owner.agentRuntime))
    throw new AppError(400, 'invalid_import_target', 'Unsupported destination agent')

  return runtime
}

async function saveFacts(batch: ImportBatch, item: ImportItem, memories: string[]) {
  // An end-to-end encrypted team's Bots run with memory off, so it keeps none of their memories (#7147).
  if (!memories.length || !(await teamCapabilities(batch.teamId)).cloudSearch) return
  const records = getMemoryProvider('native')?.records

  if (!records?.importFacts) throw new Error('Private memory import is unavailable')
  await records.importFacts({
    userId: batch.userId,
    teamId: batch.teamId,
    conversationId: item.sessionId,
    facts: memories,
  })
}

async function schedules(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot | ImportedChat,
  enabled: boolean,
) {
  const { createTrigger } = await import('@/lib/agent/trigger-service')
  const warnings = source.manualTasks.map((task) => `${task.name}: ${task.reason}`)
  const created: CreatedTrigger[] = []
  const waiting: { name: string; fact: string }[] = []

  for (const routine of source.schedules) {
    const kind = triggerKind(routine)

    if (!kind) {
      warnings.push(`${routine.name}: this schedule requires manual setup`)
      continue
    }
    const messageTemplate =
      'files' in source
        ? importedFileReferences(routine.prompt, source.files, item.sessionId)
        : routine.prompt

    try {
      const trigger = await createTrigger(
        {
          name: routine.name,
          ...kind,
          targetSessionId: item.sessionId,
          messageTemplate,
          enabled:
            batch.manifest.source.application !== 'nuphos-template' &&
            enabled &&
            routine.requestedEnabled,
          dedupeKey: `bot-import:${batch.id}:${item.kind}:${item.key}:${routine.key}`,
        },
        { userId: batch.userId, teamId: batch.teamId, source: 'user', via: 'bot_import' },
      )

      // The row type leaves _id optional; a stored Trigger always has one.
      if (trigger.id) created.push({ id: trigger.id, name: trigger.name })
    } catch (error) {
      // An event needs its owner's account connected; the Bot keeps the routine until it is.
      if (kind.triggerType === 'composio' && waitsForConnection(error)) {
        warnings.push(`${routine.name}: ${error.message}`)
        waiting.push({
          name: routine.name,
          fact: waitingRoutineFact(routine, messageTemplate),
        })
        continue
      }
      throw new ImportScheduleFailure()
    }
  }

  return { warnings, created, waiting }
}

async function skills(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot,
  archive: BotBundleArchive,
) {
  for (const skill of source.skills) {
    // Namespaced packages never replace an unrelated personal or team skill.
    const suffix = createHash('sha256')
      .update(`${batch.digest}:${source.key}:${skill.key}`)
      .digest('hex')
      .slice(0, 12)
    const name = `import-${skill.key.slice(0, 32)}-${suffix}`
    const prefix = `${skill.directory}/`
    const writes = [...archive.files]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        key: `skills/${name}/${path.slice(prefix.length)}`,
        body: Buffer.from(bytes),
        contentType: null,
      }))
    const mutationId = createHash('sha256')
      .update(`${batch.id}:${item.key}:${skill.key}`)
      .digest('hex')

    await putSkillObjects(personalSkillsScope(batch.teamId, batch.userId), writes, {
      mutationId,
      actor: { userId: batch.userId, source: 'import', conversationId: item.sessionId },
    })
  }
}

async function saveAvatar(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot,
  archive: BotBundleArchive,
) {
  if (!source.avatar) return
  const bytes = archive.files.get(source.avatar)
  const bot = await getConversationBySessionId(item.sessionId)

  if (!bytes || !bot?._id || bot.userId !== batch.userId || bot.teamId !== batch.teamId)
    throw new Error('Bot avatar destination not found')
  const avatar = await storeAvatar(bot._id.toHexString(), bytes)

  if (!(await updateBotSelf(item.sessionId, batch.userId, batch.teamId, { avatar }, 'bot_import')))
    throw new Error('Bot avatar could not be saved')
}

export function importOperations(
  batch: ImportBatch,
  archive: BotBundleArchive,
  save: ImportOperations['save'],
  /** Whether its importer may give Full Access: a person may, a task or agent token may not. */
  fullAccess: boolean,
): ImportOperations {
  return {
    checkAccess: async (owner) => {
      await checkImportDestination(owner)
    },
    save,
    bot: async (source, item, enable) => {
      if (!isOpenAbProvider(batch.agentRuntime)) throw new Error('Unsupported destination')
      const existing = await getConversationBySessionId(item.sessionId)

      // A person chose to import it, so it starts in Full Access as a Bot made with "+" does.
      if (!existing)
        await createBot(
          batch.userId,
          batch.teamId,
          fullAccess,
          {
            source: { via: 'bot_import' },
            title: source.name,
            runtimeId: batch.runtimeId,
            agentRuntime: batch.agentRuntime,
          },
          item.sessionId,
        )
      else if (existing.userId !== batch.userId || existing.teamId !== batch.teamId)
        throw new Error('Destination ownership changed')
      await updateBotSelf(item.sessionId, batch.userId, batch.teamId, {
        instructions: importedFileReferences(source.instructions, source.files, item.sessionId),
      })
      await saveTemplateOrigin(batch, item)
      await saveAvatar(batch, item, source, archive)
      await skills(batch, item, source, archive)
      await saveFacts(batch, item, source.memories)
      await importBotFiles(batch, item, source, archive, save)
      const { warnings, created, waiting } = await schedules(batch, item, source, enable)

      await saveFacts(
        batch,
        item,
        waiting.map((routine) => routine.fact),
      )

      if (item.privateChatId) {
        await upsertConversationShell({
          sessionId: item.privateChatId,
          userId: batch.userId,
          teamId: batch.teamId,
          title: '',
          firstMessage: '',
          kind: 'channel',
        })
        await addChannelAgent(item.privateChatId, item.sessionId)
        if (source.greeting)
          await startFirstTurn(
            batch,
            { ...item, privateChatId: item.privateChatId },
            { ...source, greeting: source.greeting },
            created,
            waiting.map((routine) => routine.name),
          )
      }

      return warnings
    },
    chat: async (source, item, members, lead, enable) => {
      const existing = await getConversationBySessionId(item.sessionId)

      if (
        existing &&
        (existing.userId !== batch.userId ||
          existing.teamId !== batch.teamId ||
          existing.kind !== 'channel')
      )
        throw new Error('Destination ownership changed')
      await upsertConversationShell({
        sessionId: item.sessionId,
        userId: batch.userId,
        teamId: batch.teamId,
        title: source.name,
        firstMessage: '',
        kind: 'channel',
      })
      for (const sessionId of members) await addChannelAgent(item.sessionId, sessionId)
      await agentConversations().updateOne(
        { sessionId: item.sessionId, userId: batch.userId, teamId: batch.teamId },
        {
          // Named, it is a group: with one Bot alone it would be that Bot's own chat.
          $set: {
            group: true,
            instructions: source.instructions,
            ...(lead ? { leadAgentSessionId: lead } : {}),
          },
          ...(!lead ? { $unset: { leadAgentSessionId: '' } } : {}),
        },
      )
      // Shared-chat summaries are placed in each imported member's private pool, never the team pool.
      for (const sessionId of members)
        await saveFacts(batch, { ...item, sessionId }, source.memories)

      // Scheduled prompts enter the channel through the ordinary channel delivery path.
      const selectedMembers = source.members.filter((key) => batch.selection?.botKeys.includes(key))
      const incomplete = members.length < selectedMembers.length || Boolean(source.lead && !lead)
      const warnings = incomplete
        ? ['Group schedules were not created because a selected member or lead is missing']
        : (await schedules(batch, item, source, enable)).warnings

      return warnings
    },
  }
}
