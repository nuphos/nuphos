import { WizardCopyableBlock, WizardStepList } from '../../components/ConnectorWizard'
import { t } from '../../i18n'

import { inspectKubeconfig } from './checks'
import { persistentCredentialCommand } from './persistentCredential'
import { splice } from './splice'
import { ChoiceCard } from './steps'

import type { KubeconfigAuth } from './checks'
import type { CredentialPreset } from './persistentCredential'

export type CredentialSource = 'own' | 'generate'

const AUTH_LABEL: Record<KubeconfigAuth, string> = {
  token: t('Bearer token'),
  'client-certificate': t('Client certificate'),
  exec: t('Exec plugin'),
  none: t('None found'),
}

export function CredentialStep({
  source,
  onSourceChange,
  preset,
  onPresetChange,
  kubeconfig,
  onChange,
  namespace,
}: {
  source: CredentialSource
  onSourceChange: (value: CredentialSource) => void
  preset: CredentialPreset
  onPresetChange: (value: CredentialPreset) => void
  kubeconfig: string
  onChange: (value: string) => void
  namespace: string
}) {
  return (
    <div className="space-y-3">
      <p className="text-secondary text-[12.5px] leading-relaxed">
        {t(
          'The tunnel carries bytes; it does not authenticate to Kubernetes. Nuphos acts as the identity in the kubeconfig you give it, with exactly the rights that identity has.',
        )}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <ChoiceCard
          name="onprem-credential"
          checked={source === 'own'}
          onSelect={() => onSourceChange('own')}
          title={t('Use my own kubeconfig')}
          description={t('A ServiceAccount or user you already restricted the way you want.')}
        />
        <ChoiceCard
          name="onprem-credential"
          checked={source === 'generate'}
          onSelect={() => onSourceChange('generate')}
          title={t('Create a ServiceAccount')}
          description={t('Run one script that prints a kubeconfig to paste below.')}
        />
      </div>

      {source === 'generate' && (
        <GenerateCredential namespace={namespace} preset={preset} onPresetChange={onPresetChange} />
      )}

      <label className="block">
        <div className="text-[12px] text-secondary mb-1">kubeconfig</div>
        <textarea
          value={kubeconfig}
          onChange={(event) => onChange(event.target.value)}
          rows={6}
          placeholder={`apiVersion: v1\nkind: Config\nclusters:\n  - name: ${namespace}\n    cluster:\n      server: https://10.0.0.1:6443\n      certificate-authority-data: …`}
          className="w-full px-2.5 py-1.5 rounded-md bg-surface border border-line-control text-main outline-none focus:border-line-focus font-mono text-[11.5px]"
        />
      </label>

      <BeforeSave kubeconfig={kubeconfig} preset={source === 'generate' ? preset : null} />
    </div>
  )
}

function GenerateCredential({
  namespace,
  preset,
  onPresetChange,
}: {
  namespace: string
  preset: CredentialPreset
  onPresetChange: (value: CredentialPreset) => void
}) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <ChoiceCard
          name="onprem-preset"
          checked={preset === 'full'}
          onSelect={() => onPresetChange('full')}
          title={t('Full access')}
          description={t(
            'cluster-admin. Every Nuphos feature, including terminals and port forwarding.',
          )}
        />
        <ChoiceCard
          name="onprem-preset"
          checked={preset === 'read-only'}
          onSelect={() => onPresetChange('read-only')}
          title={t('Read-only')}
          description={t(
            'The built-in view role. Browse resources and read logs; nothing can change.',
          )}
        />
      </div>
      <WizardStepList>
        <li>{t('Run this as someone who can create a ClusterRoleBinding. It:')}</li>
      </WizardStepList>
      <ul className="list-disc space-y-0.5 pl-9 text-[11.5px] leading-relaxed text-secondary">
        <li>{t('creates the nuphos-relay namespace and a nuphos ServiceAccount in it,')}</li>
        <li>
          {t('binds that ServiceAccount to the {role} ClusterRole,', {
            role: preset === 'full' ? 'cluster-admin' : 'view',
          })}
        </li>
        <li>{t('creates a long-lived token Secret for it, and')}</li>
        <li>{t('prints a kubeconfig. Nothing is sent anywhere until you paste it.')}</li>
      </ul>
      <WizardCopyableBlock value={persistentCredentialCommand(namespace, preset)} />
      <p className="text-[11px] text-tertiary leading-relaxed">
        {splice(
          t(
            'Do not use {command} here: many clusters shorten its requested lifetime to one hour, which later causes HTTP 401 errors.',
          ),
          { command: <code>kubectl create token</code> },
        )}
      </p>
    </div>
  )
}

/** What the user is about to hand over, in words, while they can still change it. */
function BeforeSave({
  kubeconfig,
  preset,
}: {
  kubeconfig: string
  preset: CredentialPreset | null
}) {
  const facts = kubeconfig.trim() ? inspectKubeconfig(kubeconfig) : null

  if (!facts && !preset) return null

  return (
    <div className="space-y-1.5 rounded-md border border-line-control bg-surface-sheet px-3 py-2 text-[12px]">
      <div className="text-[11px] uppercase tracking-wider text-tertiary">
        {t('Before you save')}
      </div>
      {preset === 'full' && (
        <p className="text-secondary">
          {t(
            'Nuphos can read and change everything in the cluster, open terminals in pods and nodes, and forward ports.',
          )}
        </p>
      )}
      {preset === 'read-only' && (
        <p className="text-secondary">
          {t(
            'Nuphos can list resources and read logs, but not Secrets. Not available: changing resources, terminals, port forwarding, and Bot or task actions that change the cluster.',
          )}
        </p>
      )}
      {!preset && (
        <p className="text-secondary">
          {t(
            'Nuphos gets the rights this identity has. After saving, they are read from your cluster and listed with what will not work.',
          )}
        </p>
      )}
      {facts && (
        <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-0.5">
          <dt className="text-tertiary">{t('Server')}</dt>
          <dd className="truncate font-mono text-[11.5px] text-main">{facts.server ?? '—'}</dd>
          <dt className="text-tertiary">{t('Signs in with')}</dt>
          <dd className="text-main">{AUTH_LABEL[facts.auth]}</dd>
        </dl>
      )}
      {facts && <KubeconfigWarnings facts={facts} />}
    </div>
  )
}

function KubeconfigWarnings({
  facts,
}: {
  facts: NonNullable<ReturnType<typeof inspectKubeconfig>>
}) {
  const warnings = [
    !facts.hasCa &&
      t('Add certificate-authority-data. Nuphos checks the API server certificate against it.'),
    facts.auth === 'exec' &&
      t(
        'Sign-in through an exec plugin is not supported yet. Use a ServiceAccount token or a client certificate.',
      ),
    facts.auth === 'none' && t('The user entry has no token or client certificate.'),
  ].filter(Boolean)

  return (
    <>
      {warnings.map((warning) => (
        <p key={String(warning)} className="text-[11.5px] text-status-warning">
          {warning}
        </p>
      ))}
      <p className="text-[11px] text-tertiary">
        {facts.inClusterServer
          ? t('This address only works from inside the cluster. That is what the relay pod needs.')
          : t('The relay pod connects to this address from inside the cluster.')}
      </p>
    </>
  )
}
