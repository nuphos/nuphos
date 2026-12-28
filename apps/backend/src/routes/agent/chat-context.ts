import { startTraceSpan } from '@/lib/agent/tracing'
import { logEvent } from '@/lib/observability'
import { requestClient } from '@/lib/request-origin'

import type { AgentChatBody, InternalChatCtx } from './types'
import type { AuthVariables } from '@/middleware/auth'
import type { Context } from 'hono'

/** What a turn needs to know about the request that started it. */
export function buildChatCtx(
  c: Context<{ Variables: AuthVariables }>,
  turn: Pick<
    InternalChatCtx,
    'requestId' | 'streamId' | 'locale' | 'localToolsEnabled' | 'kubeContext'
  > & { body: AgentChatBody },
): InternalChatCtx {
  const { body, ...rest } = turn
  const userId = c.get('userId')
  const header = (name: string) => c.req.header(name)

  return {
    ...rest,
    userId,
    currentUrl: header('X-Atlas-Url') ?? header('referer') ?? header('origin') ?? null,
    secretCardEnabled: body.clientCapabilities?.secretCard === true,
    diagramId: c.req.header('X-Atlas-Diagram-Id')?.trim() || undefined,
    isInApp: true,
    agentOrigin: 'user',
    client: requestClient(header),
  }
}

export function startChatTurnTelemetry(
  c: Context<{ Variables: AuthVariables }>,
  turn: {
    requestId: string
    userId: string
    sessionId: string
    teamId?: string
    streamId: string
    locale: string
    runtimeProvider: string
    messageCount: number
    isNewConversation: boolean
    localToolsEnabled: boolean
    body: AgentChatBody
  },
) {
  const chatSpan = startTraceSpan({
    name: 'turn',
    type: 'task',
    metadata: {
      route: '/agent/chat',
      method: 'POST',
      requestId: turn.requestId,
      userId: turn.userId,
      sessionId: turn.sessionId,
      teamId: turn.teamId,
      streamId: turn.streamId,
      locale: turn.locale,
      provider: turn.runtimeProvider,
      modelId: turn.runtimeProvider,
      isNewConversation: turn.isNewConversation,
      messageCount: turn.messageCount,
    },
  })

  logEvent('info', 'agent.chat.start', {
    request_id: turn.requestId,
    user_id: turn.userId,
    session_id: turn.sessionId,
    team_id: turn.teamId,
    stream_id: turn.streamId,
    provider: turn.runtimeProvider,
    model_id: turn.runtimeProvider,
    locale: turn.locale,
    message_count: turn.messageCount,
    is_new_conversation: turn.isNewConversation,
    resume: Boolean(turn.body.resume),
    continue_after_interruption: Boolean(turn.body.continueAfterInterruption),
    local_tools_enabled: turn.localToolsEnabled,
    client_version: c.req.header('X-Atlas-Client') ?? undefined,
  })

  return chatSpan
}
