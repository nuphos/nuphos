import clsx from 'clsx'

import { AgentProviderIcon } from '../../components/agent/panel/icons'
import { Modal } from '../../components/Modal'
import { useRuntimeQuotas } from '../../hooks/useRuntimeQuotas'
import { t } from '../../i18n'
import { signedOutHere } from '../../lib/agentName'
import { agentProvider } from '../../types/runtime'

import { agentName } from './agentPresentation'
import { DeskArt } from './BoxDesk'
import { deskModel } from './boxDeskModel'
import { clock, deskReadings } from './boxMetricsPresentation'
import { NewAgentMenu } from './BoxParts'
import { machineLine } from './boxPresentation'
import { accountState, cliGroups } from './computerDetail'
import { PreviewTag } from './PreviewTag'
import { STATUS_DOT } from './runtimePresentation'
import { RuntimeUsageRows } from './RuntimeUsageBar'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance, RuntimeQuota } from '../../types/runtime'
import type { MetricsStatus } from './boxMetricsPresentation'
import type { ReactNode } from 'react'

/** An update of the computer or of a CLI on it; `open` is what the card's update mark does. */
type Update = {
  /** Set when Nuphos itself has an update. */
  version?: string
  updating: boolean
  open: () => void
}

/** Runtime, account, status, plan left, action: one grid for the header and every row. */
const ROW = 'grid grid-cols-[minmax(0,1fr)_196px_118px_198px_88px] items-center px-6'

/** The account's own name; a default one (the CLI's name again) reads "Default". */
const accountName = (account: RuntimeInstance) =>
  agentName(account) === agentProvider(account.provider).label ? t('Default') : agentName(account)

function Account({
  account,
  quota,
  runtime,
  onSelect,
  onSignIn,
}: {
  account: RuntimeInstance
  quota?: RuntimeQuota
  runtime: ReactNode
  onSelect: (runtimeId: string) => void
  onSignIn?: (runtimeId: string) => void
}) {
  const away = accountState(account)
  const signedOut = away === t('Signed out')

  return (
    <li className={clsx(ROW, 'h-[34px] text-[12.5px]')}>
      <div className="flex min-w-0 items-center gap-2 font-medium text-main">{runtime}</div>
      <button
        type="button"
        onClick={() => onSelect(account.id)}
        className="truncate text-left text-main hover:underline"
      >
        {accountName(account)}
      </button>
      <span className="flex items-center gap-1.5 text-secondary">
        <span
          className={clsx('h-1.5 w-1.5 rounded-full', away ? STATUS_DOT.off : STATUS_DOT.online)}
        />
        {signedOut ? t('Not connected') : (away ?? t('Connected'))}
      </span>
      <div className="min-w-0">
        <RuntimeUsageRows quota={quota} inline />
      </div>
      {signedOut && onSignIn ? (
        <button
          type="button"
          onClick={() => onSignIn(account.id)}
          className="justify-self-end text-[12.5px] text-link hover:underline"
        >
          {t('Sign in')}
        </button>
      ) : (
        <span />
      )}
    </li>
  )
}

/** The readings and the update of one computer, in a row: its picture, three thin bars, the update. */
function Machine({
  device,
  on,
  metricsStatus,
  busy,
  update,
}: {
  device: AgentDevice
  on: boolean
  metricsStatus?: MetricsStatus
  busy: boolean
  update?: Update
}) {
  const { gauges, status, tone } = deskReadings(device.metrics, metricsStatus)
  const received = clock(device.metricsReceivedAt)

  return (
    <div
      className={clsx(
        'desk-readings border-b border-line-control/60 px-6 py-[18px]',
        tone === 'stale' && 'is-stale',
      )}
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
        {device.box ? (
          <img src="/computer-box.png" alt="" className="h-[89px] w-[112px] shrink-0" />
        ) : (
          <div className="relative h-[89px] w-[112px] shrink-0 overflow-hidden" aria-hidden>
            <div className="absolute left-0.5 top-0 w-[300px] origin-top-left scale-[0.36]">
              <DeskArt model={deskModel(device)} on={on} facing />
            </div>
          </div>
        )}
        {gauges.map((gauge) => (
          <div key={gauge.label} className="flex w-[184px] shrink-0 flex-col gap-1.5">
            <div className="flex items-baseline justify-between text-[12px]">
              <span className="text-secondary">{gauge.label}</span>
              <span className="font-medium tabular-nums text-main">{gauge.value}</span>
            </div>
            <span className="desk-meter">
              <i
                className={clsx(gauge.percent !== null && gauge.percent >= 85 && 'is-high')}
                style={{ transform: `scaleX(${String((gauge.percent ?? 0) / 100)})` }}
              />
            </span>
            <span className="min-h-[17px] text-[11.5px] text-tertiary">{gauge.detail}</span>
          </div>
        ))}
        {update && (
          <div className="flex w-[184px] shrink-0 flex-col items-start gap-1.5 text-[12px]">
            <span className="text-secondary">
              {update.updating ? t('Updating…') : t('Update available')}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={update.open}
              className="shrink-0 rounded-md border border-line-control px-2.5 py-1 text-[12px] font-medium text-main hover:bg-state-hover"
            >
              {update.version
                ? t('Update to v{version}', { version: update.version })
                : t('Software…')}
            </button>
          </div>
        )}
      </div>
      {tone !== 'live' && (
        <p className="mt-3 text-[11.5px] text-tertiary">
          {tone === 'stale' && received
            ? t('{status} from {time}', { status, time: received })
            : status}
        </p>
      )}
    </div>
  )
}

/** Everything about one computer: its readings and update, then every CLI with its accounts. */
export function ComputerDetailDialog({
  teamId,
  device,
  on,
  agents,
  metricsStatus,
  update,
  status,
  busy,
  here,
  onAdd,
  onSelect,
  onSignIn,
  onClose,
}: {
  teamId: string
  device: AgentDevice
  /** Whether it is reachable; an offline machine is drawn dark. */
  on: boolean
  agents: RuntimeInstance[]
  metricsStatus?: MetricsStatus
  /** Set when there is something to update. */
  update?: Update
  /** Whether it is reachable, beside the close button. */
  status?: ReactNode
  busy: boolean
  /** This is the computer the app runs on. */
  here: boolean
  onAdd: (provider: LocalAgentProvider, signIn?: string) => void
  onSelect: (runtimeId: string) => void
  onSignIn?: (runtimeId: string) => void
  onClose: () => void
}) {
  // New runtime still has the signed-out ones, to sign in again.
  const listed = agents.filter((agent) => !signedOutHere(agent))
  const groups = cliGroups(listed)
  const quotas = useRuntimeQuotas(teamId)

  return (
    <Modal
      open
      focusFirstControl={false}
      onClose={onClose}
      title={device.label}
      description={machineLine(device)}
      headerActions={status}
      headerInset="ledger"
      headerDivider
      width={1000}
    >
      <Machine device={device} on={on} metricsStatus={metricsStatus} busy={busy} update={update} />
      <div className="flex items-baseline justify-between px-6 pb-1.5 pt-4">
        <h3 className="text-[13px] font-medium text-main">{t('Runtimes')}</h3>
        <div className="flex items-baseline gap-4 text-[12px] text-tertiary">
          {listed.length > 0 && (
            <span>
              {groups.length === 1 ? t('1 CLI') : t('{n} CLIs', { n: String(groups.length) })}
              {' · '}
              {listed.length === 1
                ? t('1 account')
                : t('{n} accounts', { n: String(listed.length) })}
            </span>
          )}
          <NewAgentMenu
            text
            teamId={teamId}
            device={device}
            agents={agents}
            busy={busy}
            here={here}
            onAdd={onAdd}
          />
        </div>
      </div>
      {listed.length === 0 ? (
        <p className="px-6 pb-5 text-[12.5px] text-tertiary">{t('No runtimes yet.')}</p>
      ) : (
        <div className="pb-2.5">
          <div
            className={clsx(
              ROW,
              'h-7 text-[10.5px] font-medium uppercase tracking-[0.28px] text-tertiary',
            )}
          >
            <span>{t('Runtime')}</span>
            <span>{t('Account')}</span>
            <span>{t('Status')}</span>
            <span>{t('Plan left')}</span>
            <span />
          </div>
          {groups.map((group) => {
            const { label, preview } = agentProvider(group.provider)

            return (
              <ul key={group.provider} className="border-t border-line-control/60 py-1">
                {group.accounts.map((account, index) => (
                  <Account
                    key={account.id}
                    account={account}
                    quota={quotas.get(account.id)}
                    runtime={
                      index === 0 && (
                        <>
                          <AgentProviderIcon
                            provider={group.provider}
                            className="h-4 w-4 shrink-0"
                          />
                          <span className="truncate">{label}</span>
                          {preview && <PreviewTag />}
                        </>
                      )
                    }
                    onSelect={onSelect}
                    onSignIn={onSignIn}
                  />
                ))}
              </ul>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
