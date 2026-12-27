import clsx from 'clsx'

import {
  LOCAL_AGENT_PROVIDERS,
  WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS,
} from '../../../api/local-agent-providers'
import { AgentProviderIcon } from '../../../components/agent/panel/icons'
import { t } from '../../../i18n'
import { isWindows } from '../../../lib/platform'
import { agentProvider } from '../../../types/runtime'
import { AGENT_INSTALL } from '../../settings/agentInstall'

import { TILE, TileGrid } from './ComputerCard'
import { MissingRuntimeRow, RuntimeRow } from './RuntimeRow'
import { installedRuntimes, STATUS_TEXT } from './runtimeStatuses'

import type { LocalAgentProvider } from '../../../api'
import type { LocalAgentStatus } from '../setup/agentSetup'
import type { RuntimeStatuses } from './runtimeStatuses'

/** The card holds up to three squares a row. */
const MAX_COLUMNS = 3

/**
 * The runtimes installed on this computer, in the card beside it. They only show; one not signed
 * in carries a mark. What can still be added, and signing in, live in the list under the card.
 */
export function RuntimeTiles({ statuses }: { statuses: RuntimeStatuses }) {
  const here = installedRuntimes(statuses)

  return (
    <TileGrid label={t('Runtimes')} columns={Math.min(MAX_COLUMNS, Math.max(1, here.length))}>
      {here.map((provider) => {
        const status = statuses[provider]
        const label = `${agentProvider(provider).label} · ${STATUS_TEXT[status]()}`

        return (
          <li key={provider} className={clsx(TILE, 'shrink-0')} title={label}>
            <AgentProviderIcon provider={provider} className="h-4 w-4" aria-hidden />
            <span className="sr-only">{label}</span>
            {status === 'signed-out' && (
              <i
                aria-hidden
                className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-status-attention ring-2 ring-surface"
              />
            )}
          </li>
        )
      })}
    </TileGrid>
  )
}

type Group = { title: () => string; providers: LocalAgentProvider[] }

/** Whether Nuphos can install `provider` on this computer. */
const installable = (provider: LocalAgentProvider) =>
  Boolean(AGENT_INSTALL[provider]) &&
  !(isWindows && WINDOWS_UNSUPPORTED_LOCAL_AGENT_PROVIDERS.includes(provider))

/** Every runtime this computer can run, grouped by where it stands: ready, needs sign-in, or not installed. */
function runtimeGroups(statuses: RuntimeStatuses): Group[] {
  const by = (match: (status: LocalAgentStatus) => boolean) =>
    LOCAL_AGENT_PROVIDERS.filter((provider) => match(statuses[provider]))

  return [
    { title: () => t('Ready to use'), providers: by((s) => s === 'ready') },
    { title: () => t('Installed, sign in needed'), providers: by((s) => s === 'signed-out') },
    // A development build only finds the tool, and a slow check gives no answer, so neither can
    // tell which of the two above applies.
    { title: () => t('Installed'), providers: by((s) => s === 'found' || s === 'unknown') },
    {
      title: () => t('Not installed'),
      providers: by((s) => s === 'missing').filter(installable),
    },
    // Not yet checked, or not checkable here: shown as they are, under no heading.
    {
      title: () => '',
      providers: by((s) => s === 'checking' || s === 'unavailable'),
    },
  ].filter((group) => group.providers.length > 0)
}

/** The one list of runtimes under the computers: every runtime, in a group for each state. */
export function RuntimeGroups({ statuses }: { statuses: RuntimeStatuses }) {
  const groups = runtimeGroups(statuses)

  return (
    <div
      className="rounded-xl border border-line-control bg-surface-sheet text-left"
      aria-live="polite"
    >
      {groups.length === 0 ? (
        <p className="px-4 py-3 text-[12.5px] text-secondary">{t('No runtimes yet.')}</p>
      ) : (
        groups.map((group, index) => (
          <section
            key={group.title()}
            className={clsx(index > 0 && 'border-t border-line-control')}
          >
            {group.title() && (
              <h3 className="px-4 pt-3 text-[12px] font-medium text-tertiary">{group.title()}</h3>
            )}
            <ul
              aria-label={group.title() || t('Runtimes')}
              className="divide-y divide-line-control"
            >
              {group.providers.map((provider) =>
                statuses[provider] === 'missing' ? (
                  <MissingRuntimeRow key={provider} provider={provider} />
                ) : (
                  <RuntimeRow key={provider} provider={provider} status={statuses[provider]} />
                ),
              )}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}
