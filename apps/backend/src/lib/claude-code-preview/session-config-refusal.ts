import { AppError } from '@/lib/errors'

import { OpenAbRpcError } from './openab-acp-errors'

import type { SessionConfigSelection } from './session-config-options'

/**
 * What openab answers when the agent itself turned down `session/set_config_option`
 * (pool.rs). The value was already in the agent's own list, so this is the agent's or
 * its provider's answer, not a fault here; the agent's reason is not forwarded.
 */
const AGENT_REFUSAL = 'Agent could not confirm the configuration change'

/** A write the agent turned down, as a conflict the picker can explain; any other error as it is. */
export function refusedConfigWrite(error: unknown, selection?: SessionConfigSelection): unknown {
  if (!selection || !(error instanceof OpenAbRpcError)) return error
  if (error.code !== -32603 || error.message !== AGENT_REFUSAL) return error

  return new AppError(
    409,
    'runtime_config_rejected',
    'The runtime did not accept this model setting. Check its model provider or start a new chat.',
    undefined,
    { cause: error },
  )
}
