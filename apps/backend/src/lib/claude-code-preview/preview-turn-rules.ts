import { turnFullAccess } from '@/lib/agent/auto-mode/store'
import { buildTurnRulesMessage } from '@/routes/agent/chat-system-messages'

import type { PreviewPromptArgs } from './preview-prompt'

/** The turn rules for the mode this turn runs in; a failed lookup keeps asking for approval. */
export async function previewTurnRules(args: PreviewPromptArgs): Promise<string> {
  const owner = args.conversationOwnerUserId ?? args.userId
  const fullAccess = await turnFullAccess(args.sessionId, owner, args.userId).catch(() => false)

  return buildTurnRulesMessage(fullAccess)
}
