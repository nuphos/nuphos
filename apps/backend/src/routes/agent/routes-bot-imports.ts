import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'
import { Hono } from 'hono'

import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'
import { withBotImportAdmission } from '@/lib/agent/bot-import/admission'
import { applyImportBatch, assertImportSelection } from '@/lib/agent/bot-import/batch'
import { BUNDLE_LIMITS } from '@/lib/agent/bot-import/manifest'
import { checkImportDestination, importOperations } from '@/lib/agent/bot-import/operations'
import {
  botImportPreview,
  claimBotImport,
  discardBotImport,
  getBotImport,
  readStagedBotBundle,
  stageBotBundle,
} from '@/lib/agent/bot-import/store'
import { readBoundedBody } from '@/lib/agent/inbound-files'
import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'
import { resolveNewConversationRuntime } from '@/lib/claude-code-preview/conversation-chat-route'
import { listRuntimeInstances } from '@/lib/claude-code-preview/runtime-catalog'
import { isOpenAbProvider } from '@/lib/claude-code-preview/runtime-provider'
import { assertRuntimeFileImportSupported } from '@/lib/claude-code-preview/runtime-file-import-capability'
import { AppError } from '@/lib/errors'
import { requireAuth } from '@/middleware/auth'
import { createRouter } from '@/routes/registry/router'

import { readTeamIdCandidate, resolveVerifiedTeamId } from './team-scope'

import type { ImportOwner } from '@/lib/agent/bot-import/batch'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

export const botImportRoutes = createRouter('/agent', new Hono<{ Variables: AuthVariables }>())
// Mounted at /agent beside the main agent router: a '*' middleware would gate every /agent route.
botImportRoutes.use('/bot-imports/*', requireAuth)

/**
 * The runtime a new Bot would take, else any active one, even a paused Box: the import only
 * records it, and a Bot's first turn wakes it. Nothing is asked of the person.
 */
async function importRuntime(teamId: string, userId: string) {
  let refusal: Error | undefined
  let teamProvider: string | undefined

  try {
    const chosen = await resolveNewConversationRuntime(teamId, userId)

    if (chosen.runtimeId) return { runtimeId: chosen.runtimeId, agentRuntime: chosen.agentRuntime }
    // No id: a ready team agent runs it, so it comes before the caller's own computers.
    teamProvider = chosen.agentRuntime
  } catch (err) {
    refusal = err instanceof Error ? err : new Error(String(err))
  }
  // Only what the caller owns or added: a teammate's or a shared computer never takes the import.
  const active = (await listRuntimeInstances(teamId, userId)).filter(
    (instance) => instance.status === 'active',
  )
  const own = active.filter(
    (instance) =>
      instance.kind !== 'local' ||
      (!instance.local?.shared &&
        (instance.local?.addedBy?.userId ?? instance.local?.ownerUserId) === userId),
  )
  const instance = own.find((c) => c.kind !== 'local' && c.provider === teamProvider) ?? own[0]

  // A workspace with no runtime of its own still says so, as a new Bot does.
  if (!instance && refusal) throw refusal

  return instance && { runtimeId: instance.id, agentRuntime: instance.provider }
}

/** A preview names no runtime and takes the one a new Bot would; every later call repeats the preview's. */
async function ownerOf(
  c: Context<{ Variables: AuthVariables }>,
  options: { defaultRuntime?: boolean } = {},
): Promise<ImportOwner> {
  const teamId = await resolveVerifiedTeamId(c, readTeamIdCandidate(c))
  const runtimeId = c.req.query('runtimeId') ?? ''
  const agentRuntime = c.req.query('agentRuntime')
  const userId = c.get('userId')

  if (teamId && !runtimeId && !agentRuntime && options.defaultRuntime) {
    const target = await importRuntime(teamId, userId)

    if (target) return { userId, teamId, ...target }
  }
  if (!teamId || !runtimeId || runtimeId.length > 500 || !isOpenAbProvider(agentRuntime))
    throw new AppError(400, 'invalid_import_target', 'Choose a workspace and an accessible agent')

  return { userId, teamId, runtimeId, agentRuntime }
}

async function exportSkill(c: Context<{ Variables: AuthVariables }>, skill: string) {
  const content = await readFile(join(getBuiltinSkillsDirectory(), skill, 'SKILL.md'), 'utf8')

  return c.text(content, 200, { 'content-disposition': 'attachment; filename="SKILL.md"' })
}

botImportRoutes.handle('agent.botImports.exportSkill.list', (c) =>
  exportSkill(c, 'grok-bot-export'),
)

// Its own path: an older server answers 404 here, where a query it ignores would hand out Grok's.
botImportRoutes.handle('agent.botImports.orcaExportSkill.list', (c) =>
  exportSkill(c, 'orca-bot-export'),
)

botImportRoutes.handle('agent.botImports.preview.create', (c) =>
  withBotImportAdmission(async () => {
    const owner = await ownerOf(c, { defaultRuntime: true })

    await checkImportDestination(owner)
    const bytes = await readBoundedBody(new Response(c.req.raw.body), BUNDLE_LIMITS.uploadBytes)

    if (!bytes) throw new AppError(413, 'import_size_limit', 'Choose a ZIP smaller than 100 MB')
    const copy = c.req.query('copyId') ?? ''

    if (copy && !z.string().uuid().safeParse(copy).success)
      throw new AppError(400, 'invalid_request', 'copyId must identify an explicit new copy')
    try {
      const staged = await stageBotBundle(owner, bytes, copy)

      if (staged.manifest.bots.some((bot) => bot.files.length > 0))
        await assertRuntimeFileImportSupported(owner.teamId, owner.userId, owner.runtimeId)

      return c.json(botImportPreview(staged))
    } catch (error) {
      // Parser and system failures never echo a filename, secret or host path to the client.
      if (error instanceof AppError) throw error
      throw new AppError(
        400,
        'invalid_bot_bundle',
        'The export is invalid, unsafe or unsupported. Check the Nuphos export instructions and remove credentials before exporting again.',
      )
    }
  }),
)

botImportRoutes.handle('agent.botImports.get', async (c) =>
  c.json(botImportPreview(await getBotImport(c.req.param('batchId'), await ownerOf(c)))),
)

const selection = z
  .object({
    botKeys: z.array(z.string().max(64)).max(100),
    chatKeys: z.array(z.string().max(64)).max(100),
    enableSchedules: z.boolean(),
    scheduleActivationConfirmed: z.boolean().default(false),
  })
  .strict()

botImportRoutes.handle('agent.botImports.apply.create', (c) =>
  withBotImportAdmission(async () => {
    const owner = await ownerOf(c)
    const parsed = selection.safeParse(await c.req.json().catch(() => null))

    if (!parsed.success) throw new AppError(400, 'invalid_request', 'Invalid import selection')
    if (parsed.data.enableSchedules && !parsed.data.scheduleActivationConfirmed)
      throw new AppError(
        400,
        'schedule_confirmation_required',
        'Confirm the schedule activation shown in the preview',
      )
    await checkImportDestination(owner)
    const claimed = await claimBotImport(c.req.param('batchId'), owner)

    try {
      assertImportSelection(claimed.batch, parsed.data)
      await claimed.select({
        botKeys: parsed.data.botKeys,
        chatKeys: parsed.data.chatKeys,
        enableSchedules: parsed.data.enableSchedules,
      })
      const archive = await readStagedBotBundle(claimed.batch)
      const operations = importOperations(
        claimed.batch,
        archive,
        claimed.save,
        fullAccessFrom(c.get('principal')),
      )

      await applyImportBatch(claimed.batch, owner, parsed.data, operations)

      return c.json({ ...botImportPreview(claimed.batch), running: false })
    } finally {
      await claimed.release()
    }
  }),
)

botImportRoutes.handle('agent.botImports.stage.delete', async (c) => {
  await discardBotImport(c.req.param('batchId'), await ownerOf(c))

  return c.body(null, 204)
})
