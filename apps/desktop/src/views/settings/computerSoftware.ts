// The rows of a computer's Software dialog, from its host's report: Nuphos and each agent CLI it
// runs. The iOS sheet (ComputerUpdate.swift) reads the same report the same way.
import { newerVersion } from '../../lib/agentUpdate.ts'

import type { AgentProvider } from '../../types/runtime'
import type { RuntimeUpdateStatus } from '../../types/runtime-update'

/** The row that is Nuphos itself; the others go by their provider, which is also their update's target. */
export const NUPHOS_SOFTWARE = 'runtime'

export type SoftwareRow = {
  id: typeof NUPHOS_SOFTWARE | AgentProvider
  current?: string
  latest?: string
  newer: boolean
  /** Its update can be asked for here. */
  updatable: boolean
  updating: boolean
  error?: string
}

const stable = (version: string | undefined): version is string =>
  /^\d+\.\d+\.\d+$/u.test(version ?? '')

function row(
  id: SoftwareRow['id'],
  current: string | undefined,
  latest: string | undefined,
  update: RuntimeUpdateStatus,
): SoftwareRow {
  // Only two released versions compare.
  const newer = stable(current) && stable(latest) && newerVersion(latest, current)

  return {
    id,
    current,
    latest,
    newer,
    updatable: newer && update.targets?.includes(id) === true,
    updating: false,
  }
}

/** Empty for a backend that does not report agent CLIs. Grok updates itself, so it has no row. */
export function softwareRows(update: RuntimeUpdateStatus | undefined): SoftwareRow[] {
  if (!update?.agents) return []

  return [
    row(NUPHOS_SOFTWARE, update.currentVersion, update.latestVersion, update),
    ...update.agents
      .filter(({ provider }) => provider !== 'grok')
      .map(({ provider, currentVersion, latestVersion, updating = false, error }) => {
        const cli = row(provider, currentVersion, latestVersion, update)

        return { ...cli, updatable: cli.updatable && !updating, updating, error }
      }),
  ]
}
