import clsx from 'clsx'

import { t } from '../../i18n'

import { visibleAgent } from './agentPresentation'
import { deskReadings } from './boxMetricsPresentation'
import { AgentTile, MoreAgentsMenu, NewAgentMenu } from './BoxParts'

import './BoxDeskInfo.css'

import type { MetricsStatus } from './boxMetricsPresentation'
import type { AgentDevice } from '../../api'
import type { LocalAgentProvider } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

const clock = (iso?: string | null) => {
  const at = iso ? new Date(iso) : null

  return at && Number.isFinite(at.getTime())
    ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : null
}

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

/** Two rows of three: what the card's panel holds without rising out of the art. */
const DESK_SLOTS = 6

/** The machine's agents, or one short line about why there are none yet. Never empty slots. */
export function DeskAgents({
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
  ask,
}: {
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
  onAdd: (provider: LocalAgentProvider) => void
  /** Whether + shows (see canAddAgent); without it and without agents the row stays empty. */
  canAdd: boolean
  /** Where + would be for someone who may only use it: whom to ask (see askToAdd). */
  ask?: string
}) {
  if (away) return null
  if (starting) return <p className="desk-note">{t('Starting runtimes…')}</p>
  const visible = agents.filter(visibleAgent)

  if (visible.length === 0 && (dim || (!canAdd && !ask))) return null
  const plus = !dim && canAdd
  const room = DESK_SLOTS - (plus ? 1 : 0)
  // Past two rows, the last tile that fits says how many more there are.
  const shown = visible.length > room ? visible.slice(0, room - 1) : visible
  const hidden = visible.slice(shown.length)

  return (
    <ul className={clsx('desk-agents', dim && 'opacity-50')}>
      {shown.map((agent) => (
        <AgentTile key={agent.id} agent={agent} onSelect={() => onSelect(agent.id)} />
      ))}
      {hidden.length > 0 && (
        <li className="shrink-0">
          <MoreAgentsMenu agents={hidden} onSelect={onSelect} />
        </li>
      )}
      {plus && (
        <li className="shrink-0">
          <NewAgentMenu device={device} agents={agents} busy={busy} here={here} onAdd={onAdd} />
        </li>
      )}
      {!dim && ask && <li className="desk-note min-w-0 max-w-full truncate">{ask}</li>}
    </ul>
  )
}
