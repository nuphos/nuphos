import clsx from 'clsx'
import { useState } from 'react'

import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { useRuntimeQuotas } from '../../hooks/useRuntimeQuotas'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { agentName } from './agentPresentation'
import { DeskArt } from './BoxDesk'
import { DeskReadings } from './BoxDeskInfo'
import { deskModel } from './boxDeskModel'
import { BoxHostUpdate } from './BoxHostUpdate'
import { accountState, cliGroups } from './computerDetail'
import { PreviewTag } from './PreviewTag'
import { STATUS_DOT } from './runtimePresentation'
import { RuntimeUsageRows } from './RuntimeUsageBar'

import type { AgentDevice } from '../../api'
import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'
import type { MetricsStatus } from './boxMetricsPresentation'
import type { CliGroup } from './computerDetail'
import type { ComponentProps } from 'react'

const ROW = 'grid grid-cols-[minmax(0,1fr)_110px_minmax(0,260px)_72px] items-center gap-3 px-4'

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
    const away = accountState(account)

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
        {/* Always a cell, so Sign in keeps its column for a CLI that reports no usage. */}
        <div className="min-w-0">
          <RuntimeUsageRows quota={quotas.get(account.id)} fluid />
        </div>
        {away === t('Signed out') && onSignIn ? (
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

/** The CLI's own row. */
function CliRow({ group }: { group: CliGroup }) {
  const { label, preview } = agentProvider(group.provider)

  return (
    <div className="flex h-9 items-center gap-2 bg-state-selected/50 px-4 text-[12.5px] font-medium text-main">
      <AgentProviderIcon provider={group.provider} className="h-4 w-4 shrink-0" />
      <span className="truncate">{label}</span>
      {preview && <PreviewTag />}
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
  agents: RuntimeInstance[]
  on: boolean
  metricsStatus?: MetricsStatus
  /** The computer's own update, when it has one to offer. */
  hostUpdate?: Omit<ComponentProps<typeof BoxHostUpdate>, 'confirming' | 'onConfirmingChange'>
  onSelect: (runtimeId: string) => void
  onSignIn?: (runtimeId: string) => void
  onClose: () => void
}) {
  const { connected, rest } = cliGroups(agents)
  const quotas = useRuntimeQuotas(teamId)
  const [confirming, setConfirming] = useState(false)
  const section = (title: string, list: CliGroup[]) =>
    list.length > 0 && (
      <section aria-label={title}>
        <h3 className="px-4 pb-1 pt-4 text-[11px] font-medium uppercase tracking-wide text-tertiary">
          {title}
        </h3>
        {list.map((group) => (
          <div key={group.provider} className="border-t border-line-control/60">
            <CliRow group={group} />
            <ul>
              <AccountRows quotas={quotas} group={group} onSelect={onSelect} onSignIn={onSignIn} />
            </ul>
          </div>
        ))}
      </section>
    )

  return (
    <Modal open focusFirstControl={false} onClose={onClose} title={device.label} width={760}>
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
      {connected.length + rest.length === 0 ? (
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
