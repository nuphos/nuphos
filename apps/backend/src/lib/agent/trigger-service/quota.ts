import { config } from '@/config'
import { AppError } from '@/lib/errors'

import { credentialSource, getConversationBySessionId } from '../db'
import { credentialScopeCoversAll } from '../trigger-credential-access'
import { agentTriggers } from '../trigger-db'

import type { TriggerActorContext } from '../trigger-access'
import type { TriggerCredentialSelection } from '../trigger-credential-access'
import type { TriggerCallerContext } from './shared'

/**
 * How a new Trigger binds credentials. A caller that names a scope gets
 * `selected`; everyone else gets `all`, so the Trigger keeps following the
 * team's connectors instead of freezing today's list.
 *
 * The originating Agent session sits in between: its approved scope bounds
 * what a Trigger it spawns may reach, but only when the user actually
 * narrowed that session. A session holding everything the principal can
 * reach expresses no preference, so it yields `all`.
 *
 * `@/routes/agent` is imported lazily because it transitively imports this
 * module — a static edge here would close an initialization cycle.
 */
export async function resolveTriggerCredentialSelection(
  context: TriggerCallerContext | TriggerActorContext,
): Promise<TriggerCredentialSelection> {
  if (context.credentialMode === 'all') return { credentialMode: 'all' }
  if (context.credentialAccess) {
    return { credentialMode: 'selected', executionCredentialAccess: context.credentialAccess }
  }
  const sessionId =
    context.sessionId ?? ('sourceContext' in context ? context.sourceContext?.sessionId : undefined)

  if (!sessionId) return { credentialMode: 'all' }
  // Shared conversations are owned by someone else, so look the session up by
  // id alone. One that cannot be found in this scope must not widen to `all`.
  const conversation = await getConversationBySessionId(sessionId)

  if (!conversation || (conversation.teamId ?? undefined) !== context.teamId) {
    throw new AppError(403, 'forbidden', 'The Trigger source conversation is not in this scope')
  }
  const stored = (await credentialSource(conversation)).credentialAccess

  if (!stored) return { credentialMode: 'all' }
  const { resolveTriggerCredentialAccess, withAllExpanded } = await import('@/routes/agent')
  // "All" covers what the owner can use now, as list_credentials shows it.
  const approved = await withAllExpanded(stored, conversation.teamId, conversation.userId)
  const current = await resolveTriggerCredentialAccess(context.teamId, context.userId)

  return approved && credentialScopeCoversAll(approved, current)
    ? { credentialMode: 'all' }
    : { credentialMode: 'selected', executionCredentialAccess: approved }
}

/** Every enabled Trigger in a team consumes one of the team's slots. */
export async function assertTriggerCreationQuota(context: TriggerActorContext): Promise<void> {
  if (!context.teamId) return

  const teamTriggers = await agentTriggers().countDocuments({
    teamId: context.teamId,
    enabled: true,
  })

  if (teamTriggers >= config.agent.triggers.maxPerTeam) {
    throw new AppError(
      429,
      'team_trigger_quota_exceeded',
      `This team may have up to ${String(config.agent.triggers.maxPerTeam)} enabled Triggers.`,
    )
  }
}
