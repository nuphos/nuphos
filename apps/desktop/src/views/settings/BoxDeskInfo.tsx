import clsx from 'clsx'

import { t } from '../../i18n'
import { signedOutHere } from '../../lib/agentName'

import { clock, deskReadings } from './boxMetricsPresentation'
import { NewAgentMenu, RuntimesMenu } from './BoxParts'

import './BoxDeskInfo.css'

import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'
import type { MetricsStatus } from './boxMetricsPresentation'

/** CPU, memory and disk, on a laptop's screen or in a box's card. A live reading needs no label;
 * only a stale or missing one says so. */
export function DeskReadings({
  device,
  metricsStatus,
}: {
  device: AgentDevice
  metricsStatus?: MetricsStatus
}) {
  const readings = deskReadings(device.metrics, metricsStatus)
  const received = clock(device.metricsReceivedAt)

  if (readings.tone === 'idle') return <p className="desk-note">{readings.status}</p>

  return (
    <div className={clsx('desk-readings', readings.tone === 'stale' && 'is-stale')}>
      {readings.tone === 'stale' && (
        <p className="desk-stale">
          {received
            ? t('{status} from {time}', { status: readings.status, time: received })
            : readings.status}
        </p>
      )}
      <div className="desk-gauges" aria-label={t('Resource usage')}>
        {readings.gauges.map((gauge) => (
          <div
            key={gauge.label}
            className="desk-gauge"
            title={[gauge.label, gauge.detail].filter(Boolean).join(' · ')}
          >
            <span className="desk-gauge-label">{gauge.label}</span>
            <span className="desk-gauge-value">{gauge.value}</span>
            <span className="desk-meter">
              <i
                className={clsx(gauge.percent !== null && gauge.percent >= 85 && 'is-high')}
                style={{ transform: `scaleX(${String((gauge.percent ?? 0) / 100)})` }}
              />
            </span>
            {gauge.detail && <span className="desk-gauge-detail">{gauge.detail}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** The machine's agents, or one short line about why there are none yet. Never empty slots. */
export function DeskAgents({
  teamId,
  device,
  agents,
  starting,
  away,
  dim,
  busy,
  here,
  onSelect,
  onAdd,
  canAdd,
}: {
  teamId: string
  device: AgentDevice
  agents: RuntimeInstance[]
  /** Setting up or restarting: its runtimes are on their way. */
  starting: boolean
  /** A paused or unreachable machine lists no agents. */
  away: boolean
  dim: boolean
  busy: boolean
  /** This is the computer the app runs on. */
  here: boolean
  onSelect: (runtimeId: string) => void
  onAdd: (provider: LocalAgentProvider, signIn?: string) => void
  /** Whether + shows: on a running machine; without it and without agents the row stays empty. */
  canAdd: boolean
}) {
  if (away) return null
  if (starting) return <p className="desk-note">{t('Starting runtimes…')}</p>
  // The + menu still has the signed-out ones, to sign in again.
  const listed = agents.filter((agent) => !signedOutHere(agent))

  if (listed.length === 0 && (dim || !canAdd)) return null
  const plus = !dim && canAdd

  return (
    <ul className={clsx('desk-agents', dim && 'opacity-50')}>
      {listed.length > 0 && (
        <li className="min-w-0">
          <RuntimesMenu
            agents={listed}
            computer={device.label}
            running={!dim}
            onSelect={onSelect}
          />
        </li>
      )}
      {plus && (
        <li className="shrink-0">
          <NewAgentMenu
            teamId={teamId}
            device={device}
            agents={agents}
            busy={busy}
            here={here}
            onAdd={onAdd}
          />
        </li>
      )}
    </ul>
  )
}
