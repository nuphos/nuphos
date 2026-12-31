import { abandonPendingPreviewWaits } from './decision-waiter'
import { OpenAbAcpClient } from './openab-acp-client'

import type { AgentConversation } from '@/lib/agent/db'

/** Tells the runtime at this address to stop the conversation's turn. */
export async function cancelRuntimeTurn(
  endpoint: { url: string; authKey: string },
  conversation: Pick<AgentConversation, 'userId' | 'sessionId'>,
  openabSessionId: string,
  /** Also end what earlier turns left running; a person's Stop keeps it. */
  stopBackground = false,
): Promise<void> {
  const client = await OpenAbAcpClient.connect({
    ...endpoint,
    connectTimeoutMs: 3_000,
    callTimeoutMs: 3_000,
  })

  try {
    await client.initialize()
    client.cancel(openabSessionId, true, stopBackground)
    // Round-trip after the notification confirms delivery, not completion.
    await client.getSessionExecutionState(openabSessionId)
  } finally {
    client.close()
  }
  // A cancelled turn leaves no one to answer its cards: nothing stays parked.
  await abandonPendingPreviewWaits({
    userId: conversation.userId,
    sessionId: conversation.sessionId,
    reason: 'turn_cancelled',
  }).catch(() => {})
}
