import { requestInstances } from './instances'

export type CustomAgentProgram = { command: string; args: string[]; env: Record<string, string> }

/** Has the computer save and start its owner's Custom ACP. Only the computer keeps the program. */
export async function setLocalCustomAgent(
  target: Parameters<typeof requestInstances>[0],
  agent: CustomAgentProgram,
  options: Parameters<typeof requestInstances>[2] = {},
): Promise<void> {
  // The host starts the agent before it answers, as for `commit`.
  await requestInstances(
    target,
    { method: 'setCustomAgent', agent },
    { timeoutMs: 45_000, ...options },
  )
}
