import { requestInstances } from './instances'

import type { SealedSettings } from './instance-answers'

export type CustomAgentProgram = { command: string; args: string[]; env: Record<string, string> }

/** Has the computer save and start its owner's Custom ACP. Only the computer keeps the program. */
export async function setLocalCustomAgent(
  target: Parameters<typeof requestInstances>[0],
  agent: CustomAgentProgram | SealedSettings,
  options: Parameters<typeof requestInstances>[2] = {},
): Promise<void> {
  const { teamId } = target

  await requestInstances(target, { method: 'setCustomAgent', teamId, agent }, options)
}
