import { signNuphosToken } from '@/lib/identity'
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
    // Never this sign-in: the runtime gets its own token; a CLI token passes as is (team limit).
    nuphosToken: c.get('cliToken') ? c.get('authToken') : signNuphosToken(userId, 8 * 60 * 60),
    currentUrl: header('X-Atlas-Url') ?? header('referer') ?? header('origin') ?? null,
    secretCardEnabled: body.clientCapabilities?.secretCard === true,
    diagramId: c.req.header('X-Atlas-Diagram-Id')?.trim() || undefined,
    isInApp: true,
    agentOrigin: 'user',
    client: requestClient(header),
  }
}
