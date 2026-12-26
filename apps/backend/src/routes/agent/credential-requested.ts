import { isExplicitOptInPersonalProvider } from '@/models'

import { getAgentCredentialOptions } from './credential-options'
import { availableCredentialAccess, resolveAgentCredentialAccess } from './credential-resolve'
import { resolveConnectorCredentialAccess } from './credential-resolve-connectors'
import { normalizeCredentialSelection } from './team-scope'

import type { AgentCredentialOptions, AgentCredentialSelection } from './types'
import type { AgentConversation, AgentCredentialAccess } from '@/lib/agent/db'

/** The selection a chat request sends, as the conversation is to store it; undefined changes nothing. */
export async function requestedCredentialAccess(params: {
  selection: unknown
  /** An agent run or an agent token sent it, not the person. */
  fromAgent: boolean
  /** Undefined or null when this request starts the conversation. */
  conversation: Pick<AgentConversation, 'credentialAccess'> | null | undefined
  ownerUserId: string
  teamId: string | undefined
  userId: string
  kubeContext?: string
}): Promise<AgentCredentialAccess | undefined> {
  const { selection, conversation, teamId, userId, kubeContext } = params

  if (selection === undefined || params.ownerUserId !== userId) return undefined
  if (!params.fromAgent) {
    const stored = conversation?.credentialAccess

    return (await resolveAgentCredentialAccess({ teamId, userId, selection, stored, kubeContext }))
      .access
  }
  // What a conversation already uses is its person's to change.
  if (conversation) return undefined
  const narrowed = narrowerCredentialAccess(
    normalizeCredentialSelection(selection),
    await getAgentCredentialOptions(teamId, userId),
  )

  return narrowed && { ...narrowed, updatedAt: new Date(), updatedBy: userId }
}

/**
 * The part of `selection` that gives a new conversation less than it has with
 * nothing stored. Only connectors whose absent list means team-wide can be
 * narrowed; every other list, and "All", could only add, so an agent's are left
 * out. Undefined when nothing is narrower.
 */
export function narrowerCredentialAccess(
  selection: AgentCredentialSelection,
  options: AgentCredentialOptions,
) {
  if (selection.allCredentials) return undefined
  const connectors = resolveConnectorCredentialAccess(
    {
      ...selection,
      personalCredentialIds: selection.personalCredentialIds?.filter(
        (provider) => !isExplicitOptInPersonalProvider(provider),
      ),
    },
    options,
  )

  // An empty list counts as given.
  if (!Object.values(connectors).some(Boolean)) return undefined

  const access: Record<string, unknown> = availableCredentialAccess(connectors, options)

  // The driver writes an undefined field as null, and a stored null reads as an empty list.
  return Object.fromEntries(
    Object.entries(access).filter(([, value]) => value !== undefined),
  ) as ReturnType<typeof availableCredentialAccess>
}
