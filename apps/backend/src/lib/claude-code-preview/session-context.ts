// When a live conversation session has to be handed its context again before
// the next prompt, rather than reusing what the runtime already holds.
import { getConversationPreviewAttachment } from '@/lib/agent/db'
import { replacementPick } from '@/lib/agent/db/restart-on-saved-pick'

import { storedPick } from './session-config-options'

import type { TeamSession } from './team-openab-runtime'
import type { AgentConversation } from '@/lib/agent/db'

// Half the conversation token's TTL: a runtime that ignores per-prompt context
// still gets a fresh credential through session/resume before the old one expires.
export const SESSION_CONTEXT_REFRESH_MS = 12 * 60 * 60 * 1000

export function sessionContextStale(
  session: Pick<TeamSession, 'contextDeliveredAt'>,
  now: number,
): boolean {
  return now - (session.contextDeliveredAt ?? 0) >= SESSION_CONTEXT_REFRESH_MS
}

// The principal is the actor and which HOME they run in: the same member's own
// turn and an automated one differ in credentials, so they reload too.
export function previewSessionPrincipalChanged(
  session: Pick<TeamSession, 'userId' | 'runtime'>,
  nextUserId: string,
  nextRuntime?: Pick<NonNullable<TeamSession['runtime']>, 'env'>,
): boolean {
  return (
    session.userId !== nextUserId ||
    (nextRuntime !== undefined &&
      (session.runtime?.env?.NUPHOS_SESSION_ACTOR !== nextRuntime.env?.NUPHOS_SESSION_ACTOR ||
        (session.runtime?.env?.NUPHOS_SESSION_HOME_EPOCH ?? '0') !==
          (nextRuntime.env?.NUPHOS_SESSION_HOME_EPOCH ?? '0')))
  )
}

/** The task's folder, when it is on the runtime this session runs on. */
export function workspaceDirectory(
  conversation: Pick<AgentConversation, 'workspace'> | null | undefined,
  runtimeId: string | undefined,
): string | undefined {
  const workspace = conversation?.workspace

  return workspace && workspace.runtimeId === runtimeId ? workspace.path : undefined
}

// A turn hands the runtime the conversation's settings as stored now, so a change
// confirmed after this session opened still reaches a session the runtime recreates.
export function turnDefaults(
  session: Pick<TeamSession, 'runtime'>,
  attachment: Parameters<typeof storedPick>[0] | null,
) {
  return attachment ? storedPick(attachment) : session.runtime?.defaults
}

// For a resume outside a turn. A pick made since the last one is only in the database: a
// restarted agent that loads with the session's older pick runs it, then reports it over the
// new one. Unreadable, the resume goes on with what the session holds.
export async function storedRuntime(session: TeamSession) {
  const attachment = await getConversationPreviewAttachment(
    session.conversationId,
    session.teamId,
  ).catch(() => null)

  const pick = await replacementPick(session.conversationId, session.teamId).catch(() => undefined)

  return (
    session.runtime && {
      ...session.runtime,
      defaults: turnDefaults(session, attachment),
      replacementDefaults: pick,
    }
  )
}
