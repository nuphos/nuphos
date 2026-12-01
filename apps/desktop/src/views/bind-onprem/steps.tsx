import clsx from 'clsx'
import { Fragment, useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { WizardCopyableBlock, WizardStepList } from '../../components/ConnectorWizard'
import { t } from '../../i18n'

import { layeredChecks } from './checks'

import type { CheckLayer, CheckState } from './checks'
import type { OnpremClusterAccess, OnpremClusterInstall } from '../../types'

const POLL_INTERVAL_MS = 2000

/** Splices nodes into a translated sentence in place of its `{name}` placeholders. */
export function splice(text: string, parts: Record<string, React.ReactNode>) {
  return text
    .split(/(\{\w+\})/)
    .map((seg, i) => (
      <Fragment key={i}>{parts[/^\{(\w+)\}$/.exec(seg)?.[1] ?? ''] ?? seg}</Fragment>
    ))
}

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

const LAYER_TITLE: Record<CheckLayer, string> = {
  reach: t('Reachable'),
  tls: t('TLS'),
  authn: t('Authentication'),
  rbac: t('Permissions'),
}

const STATE_LABEL: Record<CheckState, string> = {
  ok: t('Passed'),
  warning: t('Limited'),
  failed: t('Failed'),
  skipped: t('Not checked'),
}

const STATE_DOT: Record<CheckState, string> = {
  ok: 'bg-status-success',
  warning: 'bg-status-warning',
  failed: 'bg-status-danger',
  skipped: 'bg-line-control',
}

const LAYER_FIX: Record<CheckLayer, string> = {
  reach: t(
    'Check that the relay pod is running and that the server address in the kubeconfig answers from inside the cluster.',
  ),
  tls: t(
    'A certificate was not signed by a CA this check trusts. If the error is about the relay, not your API server, the problem is on the Nuphos side. Otherwise put the CA that signed the API server certificate, with any intermediates, in certificate-authority-data.',
  ),
  authn: t(
    'The API server did not accept the credential. Create a new token Secret or paste a fresh kubeconfig.',
  ),
  rbac: t('The credential works, but some Nuphos features will not. See what it may do below.'),
}

/** One row per layer a request crosses, so a failure says where it broke and what to change. */
export function ChecksReadout({ access }: { access: OnpremClusterAccess }) {
  return (
    <div className="space-y-3">
      <ol className="divide-y divide-line-control rounded-md border border-line-control">
        {layeredChecks(access).map((check) => (
          <li key={check.layer} className="px-3 py-2 text-[12.5px]">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${STATE_DOT[check.state]}`} />
              <span className="flex-1 text-main">{LAYER_TITLE[check.layer]}</span>
              <span className="text-[11.5px] text-tertiary">{STATE_LABEL[check.state]}</span>
            </div>
            {check.detail && (
              <div className="mt-1 pl-4 font-mono text-[11px] text-secondary break-words">
                {check.detail}
              </div>
            )}
            {(check.state === 'failed' || check.state === 'warning') && (
              <p className="mt-1 pl-4 text-[11.5px] leading-relaxed text-secondary">
                {LAYER_FIX[check.layer]}
              </p>
            )}
          </li>
        ))}
      </ol>
      {access.reachable && <AccessDetails access={access} />}
    </div>
  )
}

function AccessDetails({ access }: { access: OnpremClusterAccess }) {
  return (
    <div className="space-y-3">
      <dl className="space-y-2 text-[12.5px]">
        {access.identity && (
          <Row label={t('Identity')}>
            <span className="font-mono text-[11.5px] text-main">{access.identity.username}</span>
          </Row>
        )}
        {access.permissions && (
          <Row label={permissionsLabel(access.permissions.canWrite)}>
            <ul className="space-y-0.5 text-secondary">
              {access.permissions.summary.length ? (
                access.permissions.summary.map((line) => <li key={line}>{line}</li>)
              ) : (
                <li>
                  {t('No resource permissions in {namespace}.', {
                    namespace: access.permissions.namespace,
                  })}
                </li>
              )}
            </ul>
            {access.permissions.incompleteReason && (
              <p className="mt-1 text-[11px] text-status-warning/90">
                {t(
                  '{reason} Rules missing from a partial answer could include write access, so this is not a read-only guarantee.',
                  { reason: access.permissions.incompleteReason },
                )}
              </p>
            )}
          </Row>
        )}
        {access.namespaces && (
          <Row label={t('Namespaces')}>
            {access.namespaces.denied ? (
              <span className="text-secondary">{t('Not allowed to list them.')}</span>
            ) : (
              <span className="text-secondary">
                {access.namespaces.sample.length
                  ? t('{count} visible · {sample}', {
                      count: access.namespaces.count,
                      sample: access.namespaces.sample.join(', '),
                    })
                  : t('{count} visible', { count: access.namespaces.count })}
              </span>
            )}
          </Row>
        )}
      </dl>
      {access.permissions?.canWrite === false && (
        <p className="text-[11.5px] leading-relaxed text-status-warning">
          {t(
            'Not available with these rights: changing resources, terminals, port forwarding, and Bot or task actions that change the cluster.',
          )}
        </p>
      )}
      <p className="text-[11px] text-tertiary leading-relaxed">
        {t(
          'This is what Kubernetes says the credential can do, not what we claim. Widen or narrow it with RBAC in your cluster and re-check.',
        )}
      </p>
    </div>
  )
}

/** Never call an indeterminate answer "Read-only" — see canWrite in the readout. */
function permissionsLabel(canWrite: boolean | null): string {
  if (canWrite === null) return t('Partly evaluated')

  return canWrite ? t('Can change things') : t('Read-only')
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] gap-3">
      <dt className="text-tertiary">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}
