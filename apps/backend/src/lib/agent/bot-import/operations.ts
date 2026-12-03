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
import { composioTriggersConfigured, isComposioTriggerEvent } from '@/lib/composio-triggers'
import { isValidCronExpression } from '@/lib/cron'
import { AppError } from '@/lib/errors'
import { storeAvatar } from '@/lib/identity/avatar-upload'

import { ImportScheduleFailure } from './batch'
import { importedFileReferences, importBotFiles } from './files'
import { startFirstTurn } from './first-turn'
import { saveTemplateOrigin } from './template-origin'

import type { BotBundleArchive } from './archive'
import type { ImportBatch, ImportItem, ImportOperations, ImportOwner } from './batch'
import type { ImportedBot, ImportedChat } from './manifest'
import type { CreatedTrigger } from '@/lib/agent/message-created-triggers'

export async function checkImportDestination(owner: ImportOwner) {
  const runtime = await requireRuntimeInstance(owner.teamId, owner.runtimeId, owner.userId)

  if (
    runtime.status !== 'active' ||
    runtime.provider !== owner.agentRuntime ||
    runtime.notReady ||
    (runtime.local && !runtime.local.online)
  )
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
  const records = getMemoryProvider('native')?.records

  if (!records?.importFacts) throw new Error('Private memory import is unavailable')
  await records.importFacts({
    userId: batch.userId,
    teamId: batch.teamId,
    conversationId: item.sessionId,
    facts: memories,
  })
}

/** What kind of Trigger a routine becomes, or nothing when it needs manual setup. */
function triggerKind({ schedule, timeZone }: ImportedBot['schedules'][number]) {
  if (schedule.kind === 'cron')
    return isValidCronExpression(schedule.expression)
      ? { triggerType: 'cron' as const, cronExpression: schedule.expression, timeZone }
      : null
  if (schedule.kind !== 'event' || !isComposioTriggerEvent(schedule.event)) return null
  // Without Composio on this server there is nothing to set up later either.
  if (!composioTriggersConfigured()) return null

  return {
    triggerType: 'composio' as const,
    composio: { event: schedule.event, ...(schedule.config ? { config: schedule.config } : {}) },
    ...(schedule.payloadFilters ? { payloadFilters: schedule.payloadFilters } : {}),
  }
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

  for (const routine of source.schedules) {
    const kind = triggerKind(routine)

    if (!kind) {
      warnings.push(`${routine.name}: this schedule requires manual setup`)
      continue
    }
    try {
      const trigger = await createTrigger(
        {
          name: routine.name,
          ...kind,
          targetSessionId: item.sessionId,
          messageTemplate:
            'files' in source
              ? importedFileReferences(routine.prompt, source.files, item.sessionId)
              : routine.prompt,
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
      // An event needs its owner's account connected, which the Bot can ask for later.
      if (kind.triggerType === 'composio' && error instanceof AppError && error.status < 500) {
        warnings.push(`${routine.name}: ${error.message}`)
        continue
      }
      throw new ImportScheduleFailure()
    }
  }

  return { warnings, created }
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
          true,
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
      if (source.memories.length) await saveFacts(batch, item, source.memories)
      await importBotFiles(batch, item, source, archive, save)
      const { warnings, created } = await schedules(batch, item, source, enable)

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
