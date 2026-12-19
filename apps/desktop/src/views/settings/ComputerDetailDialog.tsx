import clsx from 'clsx'
import { useState } from 'react'

import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { useRuntimeQuotas } from '../../hooks/useRuntimeQuotas'
import { t } from '../../i18n'
import { unavailable } from '../../lib/agentName'
import { useRuntimeStatusQuery } from '../../lib/query/runtime'
import { agentProvider } from '../../types/runtime'

import { agentName } from './agentPresentation'
import { DeskArt } from './BoxDesk'
import { DeskReadings } from './BoxDeskInfo'
import { deskModel } from './boxDeskModel'
import { BoxHostUpdate } from './BoxHostUpdate'
import { cliGroups } from './computerDetail'
import { PreviewTag } from './PreviewTag'
import { STATUS_DOT } from './runtimePresentation'
import { RuntimeUsageRows } from './RuntimeUsageBar'

import type { AgentDevice } from '../../api'
import type { RuntimeQuota } from '../../types/runtime'
import type { MetricsStatus } from './boxMetricsPresentation'
import type { CliGroup } from './computerDetail'
import type { ComponentProps } from 'react'

const ROW = 'grid grid-cols-[minmax(0,1fr)_96px_minmax(0,260px)_72px] items-center gap-3 px-4'

function AccountRows({
  quotas,
  group,
  onSelect,
  onSignIn,
}: {
  quotas: ReadonlyMap<string, RuntimeQuota>
  group: CliGroup
  onSelect: (runtimeId: string) => void
  onSignIn?: (runtimeId: string) => void
}) {
  return group.accounts.map((account) => {
    const away = unavailable(account)

    return (
      <li key={account.id} className={clsx(ROW, 'h-9 text-[12.5px]')}>
        <button
          type="button"
          onClick={() => onSelect(account.id)}
          className="truncate pl-6 text-left text-main hover:underline"
        >
          {agentName(account)}
        </button>
        <span className="flex items-center gap-1.5 text-secondary">
          <span
            className={clsx('h-1.5 w-1.5 rounded-full', away ? STATUS_DOT.off : STATUS_DOT.online)}
          />
          {away ?? t('Online')}
        </span>
        <RuntimeUsageRows quota={quotas.get(account.id)} fluid />
        {away && account.local?.signedIn === false && onSignIn ? (
          <Button size="sm" variant="secondary" onClick={() => onSignIn(account.id)}>
            {t('Sign in')}
          </Button>
        ) : (
          <span />
        )}
      </li>
    )
  })
}

/** The CLI's own row, with the one version every account on it shares. */
function CliRow({ teamId, group }: { teamId: string; group: CliGroup }) {
  const { label, preview } = agentProvider(group.provider)
  const version = useRuntimeStatusQuery(teamId, group.accounts[0]?.id ?? '').data?.runtimeVersion

  return (
    <div className={clsx(ROW, 'h-9 bg-state-selected/50 text-[12.5px]')}>
      <span className="flex min-w-0 items-center gap-2 font-medium text-main">
        <AgentProviderIcon provider={group.provider} className="h-4 w-4 shrink-0" />
        <span className="truncate">{label}</span>
        {preview && <PreviewTag />}
      </span>
      <span className="text-tertiary tabular-nums">{version && `v${version}`}</span>
    </div>
  )
}

/** Everything about one computer: its readings and update, then every CLI with its accounts. */
export function ComputerDetailDialog({
  teamId,
  device,
  agents,
  on,
  metricsStatus,
  hostUpdate,
  onSelect,
  onSignIn,
  onClose,
}: {
  teamId: string
  device: AgentDevice
  agents: Parameters<typeof cliGroups>[0]
  on: boolean
  metricsStatus?: MetricsStatus
  /** The computer's own update, when it has one to offer. */
  hostUpdate?: Omit<ComponentProps<typeof BoxHostUpdate>, 'confirming' | 'onConfirmingChange'>
  onSelect: (runtimeId: string) => void
  onSignIn?: (runtimeId: string) => void
  onClose: () => void
}) {
  const groups = cliGroups(agents)
  const quotas = useRuntimeQuotas(teamId)
  const [confirming, setConfirming] = useState(false)
  const connected = groups.filter((group) => group.connected)
  const rest = groups.filter((group) => !group.connected)
  const section = (title: string, list: CliGroup[]) =>
    list.length > 0 && (
      <section aria-label={title}>
        <h3 className="px-4 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-tertiary">
          {title}
        </h3>
        {list.map((group) => (
          <div key={group.provider} className="border-t border-line-control/60">
            <CliRow teamId={teamId} group={group} />
            <ul>
              <AccountRows quotas={quotas} group={group} onSelect={onSelect} onSignIn={onSignIn} />
            </ul>
          </div>
        ))}
      </section>
    )

  return (
    <Modal open onClose={onClose} title={device.label} width={760}>
      <div className="flex items-center gap-4 px-5 pb-2 pt-3">
        <div className="w-[300px] shrink-0">
          <DeskArt model={deskModel(device)} on={on} facing>
            <DeskReadings device={device} metricsStatus={metricsStatus} />
          </DeskArt>
        </div>
        {hostUpdate && (
          <BoxHostUpdate
            {...hostUpdate}
            confirming={confirming}
            onConfirmingChange={setConfirming}
          />
        )}
      </div>
      {groups.length === 0 ? (
        <p className="px-5 pb-5 text-[12.5px] text-tertiary">{t('No runtimes yet.')}</p>
      ) : (
        <div className="pb-3">
          {section(t('Connected'), connected)}
          {section(t('Not connected'), rest)}
        </div>
      )}
    </Modal>
  )
}
