// What a new session starts with, as the app's composer picks it for a first
// turn: the agent and only the model and effort it offers, Full Access, and
// the Bot it starts under.

import { ObjectId } from 'mongodb'

import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'
import { agentConversations, getConversationBySessionId } from '@/lib/agent/db'
import { currentPick } from '@/lib/agent/thread-runtime'
import { requireRuntimeInstance } from '@/lib/claude-code-preview/runtime-catalog'
import { runtimeModelCatalog } from '@/lib/claude-code-preview/runtime-models'
import { offeredSessionConfig } from '@/lib/claude-code-preview/session-config-catalog'
import { unofferedChoiceMessage } from '@/lib/claude-code-preview/session-config-options'
import { AppError } from '@/lib/errors'
import { teamWebhooks } from '@/lib/webhooks/store'

import type { StartMode } from '@/lib/agent/auto-mode/start-mode'
import type { AgentConversation } from '@/lib/agent/db'
import type { RuntimeDefaults } from '@/lib/claude-code-preview/openab-acp-session'
import type { Principal } from '@/lib/identity/principal'

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : '')

/** The model and effort the arguments ask for, or undefined when they name none. */
function requestedPick(args: Record<string, unknown>): RuntimeDefaults | undefined {
  const pick = {
    ...(text(args.model) ? { model: text(args.model) } : {}),
    ...(text(args.effort) ? { effort: text(args.effort) } : {}),
  }

  return Object.keys(pick).length ? pick : undefined
}

/** The pick when the agent offers all of it, else why not, with its choices. */
async function offeredPick(
  teamId: string,
  runtimeId: string,
  userId: string,
  pick: RuntimeDefaults,
): Promise<{ pick: RuntimeDefaults } | { refused: string }> {
  const { options, kept } = await offeredSessionConfig(
    (model) => runtimeModelCatalog(teamId, runtimeId, model, userId),
    pick,
    true,
  )
  const missing = Object.keys(pick).filter((key) => !(key in kept))

  if (!missing.length) return { pick: kept }

  return {
    refused: missing
      .map((key) => {
        const choices = options.find((option) => option.id === key)?.options ?? []

        return unofferedChoiceMessage(
          'this agent',
          key,
          String(pick[key as keyof RuntimeDefaults]),
          choices,
        )
      })
      .join(' '),
  }
}

export type StartChoice = {
  runtimeId?: string
  pick?: RuntimeDefaults
  /** The mode of the new session, which its caller owns as in the app. */
  mode?: StartMode
  /** The caller's Bot the new session starts under, as its Task. */
  bot?: AgentConversation
  /** The team webhook the new session and its Tasks report to. */
  webhookId?: string
}

/** One of the caller's own Bots in the team: a Task takes credentials and mode from its owner's Bot only. */
async function ownBot(
  sessionId: string,
  teamId: string,
  userId: string,
): Promise<AgentConversation | null> {
  const bot = await getConversationBySessionId(sessionId)

  return bot?.avatar && bot.kind !== 'channel' && bot.userId === userId && bot.teamId === teamId
    ? bot
    : null
}

/**
 * The caller's most recent standalone Task in the team: a new chat in the app
 * starts on the agent, model and effort of the last one a message was sent in.
 */
async function lastStandalone(teamId: string, userId: string) {
  return await agentConversations().findOne(
    {
      userId,
      teamId,
      parentSessionId: { $exists: false },
      avatar: { $exists: false },
      kind: { $ne: 'channel' },
      runtimeId: { $exists: true },
    },
    { sort: { lastActiveAt: -1 } },
  )
}

async function enabledWebhook(id: string, teamId: string) {
  return (
    ObjectId.isValid(id) &&
    (await teamWebhooks().countDocuments({ _id: new ObjectId(id), teamId, enabled: true })) > 0
  )
}

/** The runtime check and model pick for a new session on `runtimeId`. */
async function onRuntime(
  teamId: string,
  runtimeId: string,
  userId: string,
  pick: RuntimeDefaults | undefined,
): Promise<{ runtimeId: string; pick?: RuntimeDefaults } | { refused: string }> {
  const refused = await requireRuntimeInstance(teamId, runtimeId, userId).then(
    () => null,
    (err: unknown) => {
      if (err instanceof AppError) return err.message
      throw err
    },
  )

  if (refused) return { refused }
  if (!pick || !Object.values(pick).some(Boolean)) return { runtimeId }
  const offered = await offeredPick(teamId, runtimeId, userId, pick)

  return 'refused' in offered ? offered : { runtimeId, pick: offered.pick }
}

/**
 * What a new session starts on: the agent (`runtime_id`) and its model and
 * effort, Full Access, the team webhook it and its Tasks report to, or a
 * Bot (`parent_session_id`) whose agent, model and
 * effort it starts on and whose credentials and mode it uses. Otherwise it
 * starts as a new Task in the app does: with Full Access, on the agent, model
 * and effort of the caller's last standalone Task. An agent acting for its
 * person starts it without Full Access, which is the person's to give. An
 * existing session keeps its own; change those with nuphos_update_session.
 */
export async function startChoice(
  args: Record<string, unknown>,
  existing: AgentConversation | null,
  teamId: string,
  principal: Principal,
): Promise<StartChoice | { refused: string }> {
  const { userId } = principal
  const runtimeId = text(args.runtime_id)
  const pick = requestedPick(args)
  const fullAccess = typeof args.full_access === 'boolean' ? args.full_access : undefined
  const parentId = text(args.parent_session_id)
  const webhookId = text(args.webhook_id)

  if (existing) {
    if (runtimeId && existing.runtimeId !== runtimeId)
      return {
        refused: `runtime_id only applies to a new session; ${existing.sessionId} already runs on its own.`,
      }
    if (pick)
      return {
        refused: 'model and effort apply to a new session; change them with nuphos_update_session.',
      }
    if (fullAccess !== undefined)
      return {
        refused: 'full_access applies to a new session; change it with nuphos_update_session.',
      }
    if (parentId) return { refused: 'parent_session_id applies to a new session only.' }
    if (webhookId) return { refused: 'webhook_id applies to a new session only.' }

    return {}
  }
  if (webhookId && !(await enabledWebhook(webhookId, teamId)))
    return {
      refused: `webhook_id must be an enabled webhook of this team; ${webhookId} is not. See nuphos_webhooks.`,
    }
  const bot = parentId ? await ownBot(parentId, teamId, userId) : undefined

  if (bot === null)
    return {
      refused: `parent_session_id must be one of your Bots in this team; ${parentId} is not. See nuphos_list_sessions (bot: true).`,
    }
  if (bot && fullAccess !== undefined)
    return {
      refused:
        "A Task under a Bot runs in its Bot's permission mode. Change Full Access on the Bot.",
    }
  const base = {
    ...(bot ? { bot } : { mode: fullAccess === false ? 'ask' : fullAccessFrom(principal) }),
    ...(webhookId ? { webhookId } : {}),
  }
  // Naming none of its own: the Bot's agent, model and effort, else the last Task's.
  const from = runtimeId || pick ? undefined : (bot ?? (await lastStandalone(teamId, userId)))

  if (from?.runtimeId) {
    const inherited = await onRuntime(teamId, from.runtimeId, userId, currentPick(from))

    if (!('refused' in inherited)) return { ...inherited, ...base }
    // A model its agent no longer offers leaves the session on that agent's
    // defaults; an agent the caller can no longer use, on their default agent.
    const plain = await onRuntime(teamId, from.runtimeId, userId, undefined)

    return 'refused' in plain ? base : { ...plain, ...base }
  }
  if (!runtimeId)
    return pick
      ? { refused: 'model and effort need a runtime_id: the choices depend on the agent.' }
      : base
  const start = await onRuntime(teamId, runtimeId, userId, pick)

  return 'refused' in start ? start : { ...start, ...base }
}
