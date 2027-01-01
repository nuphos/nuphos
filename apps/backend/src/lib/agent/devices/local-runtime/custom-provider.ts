// The custom provider one of a computer's agents runs on, read and changed on that computer.
import { invalidAnswer, requestField, requestInstances } from './instances'

import type {
  CustomProviderCheck,
  CustomProviderInput,
  CustomProviderView,
  SealedSettings,
} from './instance-answers'
import type { Options, Target } from './instances'
import type { RemovableAgent } from './protocol'

/** The custom provider an agent runs on, as its computer saved it, or null; never its key. */
export async function readLocalCustomProvider(
  target: Target,
  agent: RemovableAgent,
  options: Options = {},
): Promise<CustomProviderView | null> {
  const { customProvider } = await requestInstances(
    target,
    { method: 'customProvider', ...agent },
    options,
  )

  if (customProvider === undefined) throw invalidAnswer()

  return customProvider
}

/**
 * Has the computer save an agent's custom provider, or remove it (`null`), and restart the agent.
 * Its key goes to the computer's credential store and is kept nowhere else.
 */
export async function setLocalCustomProvider(
  target: Target,
  agent: RemovableAgent,
  value: CustomProviderInput | SealedSettings | null,
  options: Options = {},
): Promise<void> {
  // Restarting the agent waits for it to stop, as removal does.
  await requestInstances(
    target,
    { method: 'setCustomProvider', ...agent, teamId: target.teamId, value },
    { timeoutMs: 45_000, ...options },
  )
}

/** Has the computer send a provider one request, saving nothing. */
export function checkLocalCustomProvider(
  target: Target,
  agent: RemovableAgent,
  value: CustomProviderInput | SealedSettings,
  options: Options = {},
): Promise<CustomProviderCheck> {
  // A gateway that does not answer is given up on by the computer first.
  return requestField(
    target,
    { method: 'checkCustomProvider', ...agent, teamId: target.teamId, value },
    'check',
    { timeoutMs: 30_000, ...options },
  )
}
