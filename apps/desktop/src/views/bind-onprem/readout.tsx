import { t } from '../../i18n'

import { layeredChecks } from './checks'

import type { CheckLayer, CheckState } from './checks'
import type { OnpremClusterAccess } from '../../types'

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
