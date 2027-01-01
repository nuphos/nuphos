// Which of the credentials a question can name a conversation is able to use now.
import { ownPersonalCredentialOptions } from '@/lib/personal-credentials'
import { effectiveCredentialAccess } from '@/routes/agent/credential-access'
import { resolveMcpServerOptions } from '@/routes/agent/credential-options-extra'

import { getConversationBySessionId } from './db'

import type { AgentConversation } from './db'
import type { CredentialRef } from './tools-skilled/decision-credentials'

/**
 * The member's own providers `conversation` both selects and has a connected account for;
 * with `since`, one first connected after it. Signing in to an account again keeps its date.
 */
export async function usableOwnProviders(
  conversation: AgentConversation,
  since?: Date,
): Promise<Set<string>> {
  const selected: string[] =
    (await effectiveCredentialAccess(conversation))?.personalCredentialIds ?? []

  if (!selected.length || !conversation.teamId) return new Set()
  const accounts = await ownPersonalCredentialOptions(conversation.userId, conversation.teamId)

  return new Set(
    accounts
      .filter(
        ({ provider, status, connectedAt }) =>
          status === 'connected' && selected.includes(provider) && (!since || connectedAt > since),
      )
      .map(({ provider }) => provider),
  )
}

/** The custom MCP servers `conversation` selects that need no sign-in from its owner now. */
async function usableMcpServers(conversation: AgentConversation): Promise<Set<string>> {
  const selected: string[] =
    (await effectiveCredentialAccess(conversation))?.mcpServerIds?.map((id) => id.toLowerCase()) ??
    []

  if (!selected.length) return new Set()
  const servers = await resolveMcpServerOptions(conversation.teamId, conversation.userId)

  return new Set(
    servers
      .filter(
        ({ id, authType, oauthStatus }) =>
          selected.includes(id) && (authType !== 'oauth' || oauthStatus === 'connected'),
      )
      .map(({ id }) => id),
  )
}

/**
 * Whether everything `refs` asks for is already selected and usable: no selection save or
 * sign-in would change anything, so a question for it could never be answered. One for
 * `another` account always needs a new one.
 */
export async function ownCredentialsUsable(
  sessionId: string,
  refs: CredentialRef[],
): Promise<boolean> {
  const conversation = await getConversationBySessionId(sessionId)

  if (!conversation) return false
  const providers = await usableOwnProviders(conversation)
  const servers = refs.some((ref) => ref.provider === 'mcp')
    ? await usableMcpServers(conversation)
    : new Set<string>()

  return refs.every((ref) =>
    ref.provider === 'personal'
      ? !ref.another && providers.has(ref.id)
      : servers.has(ref.id.toLowerCase()),
  )
}
