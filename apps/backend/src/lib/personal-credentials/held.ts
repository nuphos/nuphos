import { agentConversations } from '@/lib/agent/db'

/**
 * The one way a personal account goes to a conversation: stores the account's key
 * (accountKeyOf) in the conversation's record, then returns what to use.
 * When the write fails nothing is given. A conversation without a record stays
 * without one.
 */
export async function handOut<Given extends { account: string }>(
  sessionId: string,
  given: Given,
): Promise<Given> {
  await agentConversations().updateOne(
    { sessionId, personalHeld: { $exists: true } },
    { $addToSet: { 'personalHeld.accounts': given.account } },
  )

  return given
}
