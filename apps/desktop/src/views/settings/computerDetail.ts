import { unavailable } from '../../lib/agentName.ts'

import type { RuntimeInstance } from '../../types/runtime'

/** One CLI on a computer and the accounts signed in to it. A computer has one version of each CLI. */
export type CliGroup = {
  provider: RuntimeInstance['provider']
  accounts: RuntimeInstance[]
  connected: boolean
}

/** Connected CLIs first, then the ones with no account that can run; each keeps the catalog's order. */
export function cliGroups(agents: RuntimeInstance[]): CliGroup[] {
  const byProvider = new Map<string, RuntimeInstance[]>()

  for (const agent of agents)
    byProvider.set(agent.provider, [...(byProvider.get(agent.provider) ?? []), agent])
  const groups = [...byProvider].map(([provider, accounts]) => ({
    provider: provider as RuntimeInstance['provider'],
    accounts,
    connected: accounts.some((account) => !unavailable(account)),
  }))

  return [
    ...groups.filter((group) => group.connected),
    ...groups.filter((group) => !group.connected),
  ]
}
