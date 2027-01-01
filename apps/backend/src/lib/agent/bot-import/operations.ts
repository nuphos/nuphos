import { createBot } from '@/lib/agent/bots'
import {
  agentConversations,
  getConversationBySessionId,
  updateBotSelf,
  upsertConversationShell,
} from '@/lib/agent/db'
import { addChannelAgent, removeChannelAgent } from '@/lib/agent/db/channels'
import { requireRuntimeInstance } from '@/lib/claude-code-preview/runtime-catalog'
import { isOpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'
import { AppError } from '@/lib/errors'
import { teamCapabilities } from '@/lib/team-encryption'

import { ImportScheduleFailure } from './batch'
import { saveAvatar, saveFacts, saveSkills } from './bot-parts'
import { importedFileReferences, importBotFiles } from './files'
import { startFirstTurn } from './first-turn'
import { mayEnableSchedules } from './manifest'
import { triggerKind, waitingRoutineFact, waitsForConnection } from './routine-trigger'
import { saveTemplateOrigin } from './template-origin'
import { ImportUndo, removeImportedConversation } from './undo'

import type { BotBundleArchive } from './archive'
import type { ImportBatch, ImportItem, ImportOperations, ImportOwner } from './batch'
import type { ImportedBot, ImportedChat } from './manifest'
import type { StartMode } from '../auto-mode/start-mode'
import type { CreatedTrigger } from '@/lib/agent/message-created-triggers'

export async function checkImportDestination(owner: ImportOwner) {
  // The server writes what an export says, and such a team's names and instructions are sealed on a device.
  if (!(await teamCapabilities(owner.teamId)).serverTitles)
    throw new AppError(
      409,
      'team_end_to_end_encrypted',
      'Importing Bots is off in an end-to-end encrypted team',
    )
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

async function schedules(
  batch: ImportBatch,
  item: ImportItem,
  source: ImportedBot | ImportedChat,
  enabled: boolean,
  undo: ImportUndo,
) {
  const { createTrigger, deleteTrigger } = await import('@/lib/agent/trigger-service')
  const actor = {
    userId: batch.userId,
    teamId: batch.teamId,
    source: 'user',
    via: 'bot_import',
  } as const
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

    let isNew = true

    try {
      const trigger = await createTrigger(
        {
          name: routine.name,
          ...kind,
          targetSessionId: item.sessionId,
          messageTemplate,
          enabled: mayEnableSchedules(batch.manifest) && enabled && routine.requestedEnabled,
          dedupeKey: `bot-import:${batch.id}:${item.kind}:${item.key}:${routine.key}`,
        },
        actor,
        () => {
          isNew = false
        },
      )

      // The row type leaves _id optional; a stored Trigger always has one.
      if (trigger.id) {
        const { id } = trigger

        created.push({ id, name: trigger.name })
        if (isNew) undo.add(() => deleteTrigger(id, actor))
      }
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

export function importOperations(
  batch: ImportBatch,
  archive: BotBundleArchive,
  save: ImportOperations['save'],
  /** The mode its Bots start in. */
  mode: StartMode,
): ImportOperations {
  return {
    checkAccess: async (owner) => {
      await checkImportDestination(owner)
    },
    save,
    bot: (source, item, enable) =>
      ImportUndo.around(item.sessionId, (undo) =>
        applyBot({ batch, archive, save, mode, undo }, source, item, enable),
      ),
    chat: (source, item, members, lead, enable) =>
      ImportUndo.around(item.sessionId, (undo) =>
        applyChat({ batch, undo }, source, item, { members, lead }, enable),
      ),
  }
}

type Apply = {
  batch: ImportBatch
  archive: BotBundleArchive
  save: ImportOperations['save']
  mode: StartMode
  undo: ImportUndo
}

async function applyBot(
  { batch, archive, save, mode, undo }: Apply,
  source: ImportedBot,
  item: ImportItem,
  enable: boolean,
): Promise<string[]> {
  if (!isOpenAbProvider(batch.agentRuntime)) throw new Error('Unsupported destination')
  const instructions = importedFileReferences(source.instructions, source.files, item.sessionId)
  const existing = await getConversationBySessionId(item.sessionId)

  if (!existing) {
    undo.add(() => removeImportedConversation(batch, item.sessionId))
    await createBot(
      batch.userId,
      batch.teamId,
      mode,
      {
        source: { via: 'bot_import' },
        title: source.name,
        runtimeId: batch.runtimeId,
        agentRuntime: batch.agentRuntime,
      },
      item.sessionId,
    )
  } else if (existing.userId !== batch.userId || existing.teamId !== batch.teamId)
    throw new Error('Destination ownership changed')
  await updateBotSelf(item.sessionId, batch.userId, batch.teamId, { instructions })
  await saveTemplateOrigin(batch, item)
  await saveAvatar(batch, item, source, archive, undo)
  await saveSkills(batch, item, source, archive, undo)
  await saveFacts(batch, item, source.memories, undo)
  await importBotFiles(batch, item, source, archive, save)
  const { warnings, created, waiting } = await schedules(batch, item, source, enable, undo)

  await saveFacts(
    batch,
    item,
    waiting.map((routine) => routine.fact),
    undo,
  )

  if (item.privateChatId) {
    const { privateChatId } = item

    if (!(await getConversationBySessionId(privateChatId)))
      undo.add(() => removeImportedConversation(batch, privateChatId))
    await upsertConversationShell({
      sessionId: privateChatId,
      userId: batch.userId,
      teamId: batch.teamId,
      title: '',
      firstMessage: '',
      kind: 'channel',
    })
    await addChannelAgent(privateChatId, item.sessionId)
    if (source.greeting)
      await startFirstTurn(
        batch,
        { ...item, privateChatId },
        { ...source, greeting: source.greeting },
        created,
        waiting.map((routine) => routine.name),
      )
  }

  return warnings
}

async function applyChat(
  { batch, undo }: Pick<Apply, 'batch' | 'undo'>,
  source: ImportedChat,
  item: ImportItem,
  { members, lead }: { members: string[]; lead: string | undefined },
  enable: boolean,
): Promise<string[]> {
  const existing = await getConversationBySessionId(item.sessionId)

  if (
    existing &&
    (existing.userId !== batch.userId ||
      existing.teamId !== batch.teamId ||
      existing.kind !== 'channel')
  )
    throw new Error('Destination ownership changed')
  if (!existing) undo.add(() => removeImportedConversation(batch, item.sessionId))
  await upsertConversationShell({
    sessionId: item.sessionId,
    userId: batch.userId,
    teamId: batch.teamId,
    title: source.name,
    firstMessage: '',
    kind: 'channel',
  })
  for (const sessionId of members) {
    // An earlier apply made the chat: take back only the members this one adds.
    if (existing && !existing.agentSessionIds?.includes(sessionId))
      undo.add(() => removeChannelAgent(item.sessionId, sessionId))
    await addChannelAgent(item.sessionId, sessionId)
  }
  if (existing)
    undo.add(() => {
      const { leadAgentSessionId } = existing

      return agentConversations().updateOne(
        { sessionId: item.sessionId, userId: batch.userId, teamId: batch.teamId },
        leadAgentSessionId
          ? { $set: { leadAgentSessionId } }
          : { $unset: { leadAgentSessionId: '' } },
      )
    })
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
    await saveFacts(batch, { ...item, sessionId }, source.memories, undo)

  // Scheduled prompts enter the channel through the ordinary channel delivery path.
  const selectedMembers = source.members.filter((key) => batch.selection?.botKeys.includes(key))
  const incomplete = members.length < selectedMembers.length || Boolean(source.lead && !lead)

  return incomplete
    ? ['Group schedules were not created because a selected member or lead is missing']
    : (await schedules(batch, item, source, enable, undo)).warnings
}
