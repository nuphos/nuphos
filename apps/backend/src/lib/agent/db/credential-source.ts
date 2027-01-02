import { AppError } from '@/lib/errors'
import { outsideTokenTeamScope } from '@/lib/identity/token-team-scope'

import { descendantSessionIds } from './archive'
import { isBot, NOT_A_BOT } from './read-state'
import { agentConversations, withTeamScope } from './shared'

import type { AgentConversation } from './shared'
import type { ClientSession } from 'mongodb'

type Link = Pick<AgentConversation, 'sessionId' | 'userId' | 'teamId' | 'parentSessionId'>
export type CredentialSource = Link &
  Pick<AgentConversation, 'credentialAccess' | 'metadata' | 'agentRuntime' | 'kind' | 'avatar'>

const projection = {
  sessionId: 1,
  userId: 1,
  teamId: 1,
  parentSessionId: 1,
  credentialAccess: 1,
  agentRuntime: 1,
  'metadata.source': 1,
  kind: 1,
  avatar: 1,
}

/**
 * The conversation whose credentials and computers `conversation` uses: a Task
 * under a Bot uses its topmost ancestor's selection and has none of its own.
 * A Bot is a tree of its own (NOT_A_BOT), so the chain ends at the first Bot,
 * and a Bot nested under another one keeps its own selection.
 * Only the same owner's ancestors count, so a parent that is gone or someone
 * else's ends the chain there.
 */
export async function credentialSource<T extends Link>(
  conversation: T,
  session?: ClientSession,
): Promise<T | CredentialSource> {
  const seen = new Set([conversation.sessionId])
  let source: T | CredentialSource = conversation

  // A nested Bot ends the chain at once. Read from the database: callers load
  // `conversation` with their own projections.
  if (
    source.parentSessionId &&
    !(await agentConversations().findOne(
      { sessionId: source.sessionId, ...NOT_A_BOT },
      { projection: { _id: 1 }, session },
    ))
  )
    return source

  while (source.parentSessionId && !seen.has(source.parentSessionId)) {
    const parent: CredentialSource | null = await agentConversations().findOne(
      {
        ...withTeamScope(
          { sessionId: source.parentSessionId, userId: source.userId },
          source.teamId,
        ),
        kind: { $ne: 'channel' },
      },
      { projection, session },
    )

    if (!parent) break
    seen.add(parent.sessionId)
    source = parent
    if (isBot(parent)) break
  }

  return source
}

/** As `credentialSource`, from a session id; null when there is no such conversation. */
export async function credentialSourceOf(
  sessionId: string,
  session?: ClientSession,
): Promise<CredentialSource | null> {
  const conversation = await agentConversations().findOne({ sessionId }, { projection, session })

  return conversation && credentialSource(conversation, session)
}

/**
 * Whether `conversation`, moved under `parentSessionId` (null: under none), would use the
 * selection it uses now, or the one `moverSessionId` uses. Compares whose selection it is,
 * not what is in it: that can change later. Looked up as a turn does, without the team
 * limit of an agent token: it would hide a parent that has no team, which a turn uses.
 */
export async function keepsCredentialSource(
  conversation: Link,
  parentSessionId: string | null,
  moverSessionId: string | undefined,
  session: ClientSession,
): Promise<boolean> {
  return outsideTokenTeamScope(async () => {
    const { sessionId: after } = await credentialSource(
      { ...conversation, parentSessionId: parentSessionId ?? undefined },
      session,
    )

    if (after === (await credentialSource(conversation, session)).sessionId) return true
    if (moverSessionId === undefined) return false

    return after === (await credentialSourceOf(moverSessionId, session))?.sessionId
  })
}

/** An agent asked for a change that `keepsCredentialSource` rules out. */
export const moveNotAllowed = () =>
  new AppError(
    403,
    'move_not_allowed',
    'That would change whose credentials and mode the conversation uses. Its owner can make it in the app.',
  )

/** Every conversation that uses `source`'s selection: itself and the Tasks below it. */
export async function credentialHeirs(source: Link): Promise<string[]> {
  return [
    source.sessionId,
    ...(await descendantSessionIds(
      source.sessionId,
      withTeamScope({ userId: source.userId }, source.teamId),
    )),
  ]
}
