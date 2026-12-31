import { fullAccessFrom } from '@/lib/agent/auto-mode/start-mode'

import type { AgentChatBody } from './types'
import type { StartMode } from '@/lib/agent/auto-mode/start-mode'
import type { AgentConversation } from '@/lib/agent/db'
import type { Principal } from '@/lib/identity/principal'

/** The turn that starts a conversation, including a row transcript sync created first. */
export function isFirstTurn(
  body: Pick<AgentChatBody, 'resume' | 'messages' | 'baseIndex'>,
  conversation: Pick<AgentConversation, 'messageCount'> | null,
): boolean {
  return (
    !body.resume &&
    !body.baseIndex &&
    body.messages.length === 1 &&
    body.messages[0]?.role === 'user' &&
    (!conversation || conversation.messageCount <= 1)
  )
}

export function shouldInitializePermissionMode(
  body: Pick<AgentChatBody, 'resume' | 'permissionMode' | 'messages' | 'baseIndex'>,
  conversation: Pick<AgentConversation, 'messageCount'> | null,
): boolean {
  return (
    (body.permissionMode === 'auto' || body.permissionMode === 'bypass') &&
    isFirstTurn(body, conversation)
  )
}

export const requestedStartMode = (
  body: Pick<AgentChatBody, 'permissionMode'>,
  principal: Principal | undefined,
): StartMode => (body.permissionMode === 'bypass' ? fullAccessFrom(principal) : 'ask')
