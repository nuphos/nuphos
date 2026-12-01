import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { WizardCopyableBlock, WizardStepList } from '../../components/ConnectorWizard'
import { t } from '../../i18n'

import { splice } from './splice'

import type { OnpremClusterInstall } from '../../types'

const POLL_INTERVAL_MS = 2000

export type ConnectionPath = 'direct' | 'relay'

/** Direct needs a runtime-side check the backend cannot run yet, so the prototype only shows it. */
const DIRECT_PATH_AVAILABLE = false

export function NameStep({
  label,
  onChange,
  path,
  onPathChange,
  onSubmit,
}: {
  label: string
  onChange: (value: string) => void
  path: ConnectionPath
  onPathChange: (value: ConnectionPath) => void
  onSubmit: () => void
}) {
  const paths: [ConnectionPath, string, string][] = [
    [
      'direct',
      t('Directly from where Bots and tasks run'),
      t(
        'For a cluster the computer that runs them can already reach, for example over your VPN. Nothing is installed in the cluster.',
      ),
    ],
    [
      'relay',
      t('Through the Nuphos relay'),
      t(
        'For a cluster with no reachable API server. You run one small pod in it; the pod dials out to Nuphos and nothing dials in. It needs no inbound port, no Service and no privileges.',
      ),
    ],
  ]

  return (
    <div className="space-y-3">
      <label className="block">
        <div className="text-[12px] text-secondary mb-1">{t('Name')}</div>
        <input
          value={label}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onSubmit()
          }}
          placeholder="acme-dc1"
          autoFocus
          className="w-full px-2.5 py-1.5 rounded-md bg-surface border border-line-control text-main outline-none focus:border-line-focus font-mono text-[12.5px]"
        />
        <div className="text-[11px] text-tertiary mt-1">
          {splice(t('Becomes the kubectl context Nuphos uses — {context}.'), {
            context: <code>onprem/{label || 'acme-dc1'}/cluster</code>,
          })}
        </div>
      </label>
      <div className="text-[12px] text-secondary">{t('How Nuphos reaches the API server')}</div>
      <div className="space-y-2">
        {paths.map(([value, title, description]) => {
          const disabled = value === 'direct' && !DIRECT_PATH_AVAILABLE

          return (
            <ChoiceCard
              key={value}
              name="onprem-path"
              checked={path === value}
              disabled={disabled}
              onSelect={() => onPathChange(value)}
              title={title}
              description={description}
              badge={disabled ? t('Not in this prototype') : undefined}
            />
          )
        })}
      </div>
    </div>
  )
}

export function ChoiceCard({
  name,
  checked,
  disabled,
  onSelect,
  title,
  description,
  badge,
}: {
  name: string
  checked: boolean
  disabled?: boolean
  onSelect: () => void
  title: string
  description: string
  badge?: string
}) {
  return (
    <label
      className={clsx(
        'flex items-start gap-3 rounded-lg border px-3.5 py-2.5 transition-colors',
        checked ? 'border-action-primary/60 bg-state-selected' : 'border-line-control',
        disabled && 'opacity-60',
      )}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onSelect}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-[12.5px] font-medium text-main">
          {title}
          {badge && <span className="text-[10.5px] font-normal text-tertiary">{badge}</span>}
        </span>
        <span className="mt-0.5 block text-[11.5px] leading-relaxed text-tertiary">
          {description}
        </span>
      </span>
    </label>
  )
}

export function InstallStep({
  teamId,
  clusterId,
  install,
  connected,
  agentVersion,
  onConnected,
}: {
  teamId: string
  clusterId: string
  install: OnpremClusterInstall
  connected: boolean
  agentVersion: string | null
  onConnected: (agentVersion: string | null) => void
}) {
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null)
  const [relayDown, setRelayDown] = useState(false)
  const stop = useRef(false)

  useEffect(() => {
    stop.current = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function poll() {
      try {
        const status = await api.atlasOnpremClusterConnection(teamId, clusterId)

        if (stop.current) return
        setRelayDown(status.connected === null)
        setLastSeenAt(status.lastSeenAt ?? null)
        if (status.connected) {
          onConnected(status.agentVersion ?? null)

          return // Connected is terminal: stop polling.
        }
      } catch {
        // A failed poll is not news — the pod is probably still starting.
      }
      if (!stop.current) timer = setTimeout(() => void poll(), POLL_INTERVAL_MS)
    }

    void poll()

    return () => {
      stop.current = true
      if (timer) clearTimeout(timer)
    }
  }, [teamId, clusterId, onConnected])

  return (
    <div className="space-y-3">
      <WizardStepList>
        <li>{t('Run this against the cluster, as someone who can create a namespace.')}</li>
      </WizardStepList>
      <WizardCopyableBlock value={`kubectl apply -f - <<'EOF'\n${install.manifest}EOF`} />
      <p className="text-[11px] text-tertiary leading-relaxed">
        {t(
          'The token in it is shown once and we keep no copy. To cut access off later, scale the deployment to zero — that is instant and does not need us.',
        )}
      </p>

      <div
        className={`flex items-center gap-2 rounded-md border px-3 py-2 text-[12.5px] ${
          connected
            ? 'border-status-success/60 bg-status-success/30 text-status-success'
            : 'border-line-control bg-surface-sheet text-secondary'
        }`}
      >
        <span
          className={`h-2 w-2 rounded-full ${connected ? 'bg-status-success' : 'animate-pulse bg-line-control'}`}
        />
        {connected ? (
          <span>
            {agentVersion
              ? t('Tunnel connected · build {version}.', { version: agentVersion })
              : t('Tunnel connected.')}
          </span>
        ) : relayDown ? (
          <span>{t('Nuphos cannot reach its own relay right now — this one is on us.')}</span>
        ) : (
          <span>
            {lastSeenAt
              ? t('Waiting for the tunnel to connect · last seen {time}…', {
                  time: new Date(lastSeenAt).toLocaleTimeString(),
                })
              : t('Waiting for the tunnel to connect…')}
          </span>
        )}
      </div>
    </div>
  )
}
