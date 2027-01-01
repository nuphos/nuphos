// A question that asks for a connector is answered by selecting it: whoever
// selects it (the user in the picker, a parent agent's grant), the question
// leaves the Inbox and the agent that asked is told to continue.
import { randomUUID } from 'node:crypto'

import { logError, logEvent } from '@/lib/observability'
import { ownPersonalCredentialOptions } from '@/lib/personal-credentials'
import { effectiveCredentialAccess } from '@/routes/agent/credential-access'
import { resolveMcpServerOptions } from '@/routes/agent/credential-options-extra'

import { credentialHeirs, getConversationBySessionId } from './db'
import { credentialSourceOf } from './db/credential-source'
import { agentConversations } from './db/shared'
import { openInputRequests, resolveInputRequest } from './db/pending-decision'
import { systemSender } from './message-metadata'
import { CONNECTABLE_PROVIDERS, isConnectableProvider } from './tools-skilled/decision-tools'

import type { AgentConversation, AgentCredentialAccess } from './db'
import type { InputRequest } from './db/pending-decision'
import type { CredentialRef } from './tools-skilled/decision-credentials'
import type { SelectionKey } from '@/lib/claude-code-preview/credential-lister'
import type { PersonalCredentialProvider } from '@/models'

export type AddedCredentialIds = Partial<Record<SelectionKey | 'mcpServerIds', string[]>>

/** The ids each selection field has in `after` and did not have in `before`. */
export function addedCredentialIds(
  before: Partial<AgentCredentialAccess> | undefined,
  after: Partial<AgentCredentialAccess>,
): AddedCredentialIds {
  const added: AddedCredentialIds = {}

  for (const [key, ids] of Object.entries(after)) {
    if (!Array.isArray(ids)) continue
    const had = new Set(before?.[key as SelectionKey] ?? [])
    const fresh = ids.filter((id: string) => !had.has(id))

    if (fresh.length) added[key as SelectionKey] = fresh
  }

  return added
}

/** The providers of `request` that `added` selects; a personal credential's id is its provider. */
export function selectedProviders(request: InputRequest, added: AddedCredentialIds): string[] {
  // An exact own credential is answered only by selecting it, never by a team binding.
  if (request.credentials?.length) {
    return request.credentials
      .filter((ref) =>
        ref.provider === 'mcp'
          ? Boolean(added.mcpServerIds?.some((id) => id.toLowerCase() === ref.id.toLowerCase()))
          : Boolean(added.personalCredentialIds?.includes(ref.id)),
      )
      .map((ref) => `${ref.provider} ${ref.id}`)
  }

  return (request.providers ?? []).filter((provider) => {
    const key = isConnectableProvider(provider) ? CONNECTABLE_PROVIDERS[provider] : undefined

    const matched =
      key === 'managedConnectorIds'
        ? added.managedConnectorIds?.includes(provider) ||
          (provider === 'monid' && Boolean(added.monidIntegrationIds?.length))
        : Boolean(key && added[key]?.length)

    return Boolean(matched || added.personalCredentialIds?.includes(provider))
  })
}

/**
 * Answers the open questions that `added` selects a provider of, in the
 * conversation and in the Tasks below it that use its selection, then starts a
 * turn that tells each agent so. It returns once the questions are closed, so a
 * client that reloads them when the selection is saved sees them gone; the
 * agents wake after. Best-effort: the selection is already saved, and a
 * question left open can still be answered by hand.
 */
export async function answerCredentialAsks(sessionId: string, added: AddedCredentialIds) {
  if (Object.keys(added).length === 0) return
  const conversation = await getConversationBySessionId(sessionId).catch(() => null)

  if (!conversation) return
  const heirs = await credentialHeirs(conversation).catch(() => [sessionId])

  await Promise.all(heirs.map((heir) => answerAsksIn(heir, added)))
}

/** The member's own providers `conversation` both selects and has a connected account for. */
async function usableOwnProviders(conversation: AgentConversation): Promise<Set<string>> {
  const selected: string[] =
    (await effectiveCredentialAccess(conversation))?.personalCredentialIds ?? []

  if (!selected.length || !conversation.teamId) return new Set()
  const accounts = await ownPersonalCredentialOptions(conversation.userId, conversation.teamId)

  return new Set(
    accounts
      .filter(({ provider, status }) => status === 'connected' && selected.includes(provider))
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
 * `another` account is answered by the next sign-in, whatever is connected already.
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

/**
 * Answers open questions for the member's own credential once they (re)connect one that is
 * already selected, which no selection save would report as added.
 */
export async function answerOwnSignInAsks(
  userId: string,
  provider: PersonalCredentialProvider,
): Promise<void> {
  try {
    const conversations = await agentConversations()
      .find({
        userId,
        inputRequests: {
          $elemMatch: {
            status: 'open',
            credentials: { $elemMatch: { provider: 'personal', id: provider } },
          },
        },
      })
      .toArray()

    for (const conversation of conversations) {
      // One unreadable conversation must not leave the others unanswered.
      const usable = await usableOwnProviders(conversation).catch((error: unknown) => {
        logError('agent.pending_decision.own_sign_in_failed', error, {
          session_id: conversation.sessionId,
          provider,
        })

        return new Set<string>()
      })

      if (!usable.has(provider)) continue
      await answerAsksIn(conversation.sessionId, { personalCredentialIds: [provider] }, true)
    }
  } catch (error) {
    logError('agent.pending_decision.own_sign_in_failed', error, { provider })
  }
}

/**
 * Answers open custom-MCP browser sign-in questions once the member claims a
 * grant, for conversations where that server is already selected (or under All).
 */
export async function answerCustomMcpSignInAsks(
  userId: string,
  teamId: string,
  serverId: string,
): Promise<void> {
  try {
    const normalizedId = serverId.toLowerCase()
    const conversations = await agentConversations()
      .find({
        userId,
        teamId,
        inputRequests: {
          $elemMatch: {
            status: 'open',
            'credentials.provider': 'mcp',
          },
        },
      })
      .toArray()

    for (const conversation of conversations) {
      const source = await credentialSourceOf(conversation.sessionId).catch(() => null)
      const access = source?.credentialAccess
      const selected =
        Boolean(access?.allCredentials) ||
        (access?.mcpServerIds ?? []).some((id) => id.toLowerCase() === normalizedId)

      if (!selected) continue
      await answerAsksIn(conversation.sessionId, { mcpServerIds: [serverId] })
    }
  } catch (error) {
    logError('agent.pending_decision.custom_mcp_sign_in_failed', error, {
      team_id: teamId,
      server_id: serverId,
    })
  }
}

/** `exactOnly` leaves alone the questions any access answers: a sign-in selects nothing new. */
async function answerAsksIn(sessionId: string, added: AddedCredentialIds, exactOnly = false) {
  try {
    const conversation = await getConversationBySessionId(sessionId)

    if (!conversation?.teamId) return
    const answered: string[] = []
    const providers = new Set<string>()

    for (const request of openInputRequests(conversation)) {
      const selected =
        exactOnly && !request.credentials?.length ? [] : selectedProviders(request, added)

      // Only the call that resolves it wakes the agent, so a question wakes it once.
      if (
        selected.length &&
        (await resolveInputRequest(sessionId, conversation.userId, request.id))
      ) {
        answered.push(request.id)
        selected.forEach((provider) => providers.add(provider))
      }
    }
    if (!answered.length) return
    logEvent('info', 'agent.pending_decision.credential_selected', {
      session_id: sessionId,
      request_ids: answered.join(','),
    })
    void wake(conversation, conversation.teamId, answered, [...providers])
  } catch (error) {
    logError('agent.pending_decision.credential_selected_failed', error, { session_id: sessionId })
  }
}

/** Tells the agent its questions are answered by the credentials now selected. */
async function wake(
  conversation: AgentConversation,
  teamId: string,
  answered: string[],
  providers: string[],
) {
  try {
    const { startConversationTurn } = await import('./conversation-turn')
    const { run } = await startConversationTurn(
      {
        userId: conversation.userId,
        teamId,
        targetSessionId: conversation.sessionId,
        messageId: randomUUID(),
        locale: conversation.metadata?.locale ?? 'en-US',
      },
      conversation,
      `The credentials you asked for are now selected for this conversation (${providers.join(', ')}), ` +
        `so your question is answered (requestId ${answered.join(', ')}). ` +
        'Call list_credentials to see them, then continue the task.',
      'agent.resource',
      systemSender({ kind: 'nuphos', subkind: 'credentials' }, 'Nuphos'),
    )

    await run
  } catch (error) {
    logError('agent.pending_decision.credential_selected_failed', error, {
      session_id: conversation.sessionId,
    })
  }
}
