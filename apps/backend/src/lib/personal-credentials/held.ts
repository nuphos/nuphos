import { agentConversations } from '@/lib/agent/db'
import { CUSTOM_MCP_PROVIDER, isExplicitOptInPersonalProvider, personalCredentials } from '@/models'
import { effectiveCredentialAccess } from '@/routes/agent/credential-access'

import { accountKeyOf } from './account-key'

import type { AgentCredentialAccess } from '@/lib/agent/db'
import type { PersonalCredential } from '@/models'

const withRecord = (sessionId: string) => ({ sessionId, personalHeld: { $exists: true } })

/**
 * Adds accounts to the conversation's record of the personal accounts it could
 * use. A conversation without a record stays without one. Await it before the
 * account is handed out: when the write fails, nothing may be.
 */
export async function noteHeld(sessionId: string, accounts: string[]): Promise<void> {
  if (accounts.length === 0) return
  await agentConversations().updateOne(withRecord(sessionId), {
    $addToSet: { 'personalHeld.accounts': { $each: accounts } },
  })
}

/** Whether a turn may use this account of its actor's, by the conversation's selection. */
function usable(
  row: Pick<PersonalCredential, 'provider' | 'customMcpServerId'>,
  access: AgentCredentialAccess | undefined,
  asOwner: boolean,
): boolean {
  if (row.provider === CUSTOM_MCP_PROVIDER)
    return access?.mcpServerIds?.includes(row.customMcpServerId ?? '') ?? false
  // A turn acts as its sender on GitHub and Linear, through the team's binding.
  if (row.provider === 'github' || row.provider === 'linear') {
    const bindings =
      row.provider === 'github' ? access?.githubInstallationIds : access?.linearWorkspaceIds

    if (bindings?.length !== 0 && !access?.teamIdentity?.includes(row.provider)) return true
  }
  // The rest is only for the owner. No list keeps its reach, except where a choice is required.
  if (!asOwner) return false

  return (
    access?.personalCredentialIds?.includes(row.provider) ??
    !isExplicitOptInPersonalProvider(row.provider)
  )
}

/** Notes every personal account a turn could use, before it gets its conversation token. */
export async function noteUsableAccounts(turn: {
  sessionId: string
  teamId: string
  actorUserId: string
  ownerUserId: string
  /** The actor sent this turn's message. */
  humanTurn?: boolean
}): Promise<void> {
  const conversation = await agentConversations().findOne(withRecord(turn.sessionId), {
    projection: { sessionId: 1, userId: 1, teamId: 1, parentSessionId: 1, credentialAccess: 1 },
  })

  if (!conversation) return
  const asOwner = turn.actorUserId === turn.ownerUserId
  const access = await effectiveCredentialAccess(conversation)
  const rows = await personalCredentials().find({ userId: turn.actorUserId }).toArray()

  // A turn that acts for a teammate without being their message uses only their MCP sign-ins.
  await noteHeld(
    turn.sessionId,
    rows
      .filter(
        (row) =>
          (!row.teamId || row.teamId === turn.teamId) &&
          (asOwner || turn.humanTurn || row.provider === CUSTOM_MCP_PROVIDER) &&
          usable(row, access, asOwner),
      )
      .map(accountKeyOf),
  )
}
