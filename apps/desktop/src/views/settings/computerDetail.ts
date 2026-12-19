import { t } from '../../i18n/index.ts'
import { unavailable, usable } from '../../lib/agentName.ts'

import type { RuntimeInstance } from '../../types/runtime'

/** One CLI on a computer and the accounts signed in to it. */
export type CliGroup = { provider: RuntimeInstance['provider']; accounts: RuntimeInstance[] }

/** Why an account cannot take a turn now, or null when it can. */
export function accountState(account: RuntimeInstance): string | null {
  if (account.deletion) return t('Deleting…')
  if (account.status !== 'active') return t('Disabled')

  return unavailable(account) ?? (usable(account) ? null : t('Starting…'))
}

/** The CLIs with an account that can run, and the rest; each keeps the order of `agents`. */
export function cliGroups(agents: RuntimeInstance[]) {
  const byProvider = new Map<RuntimeInstance['provider'], RuntimeInstance[]>()

  for (const agent of agents)
    byProvider.set(agent.provider, [...(byProvider.get(agent.provider) ?? []), agent])
  const groups: CliGroup[] = [...byProvider].map(([provider, accounts]) => ({ provider, accounts }))
  const connected = (group: CliGroup) =>
    group.accounts.some((account) => accountState(account) === null)

  return {
    connected: groups.filter(connected),
    rest: groups.filter((group) => !connected(group)),
  }
}
