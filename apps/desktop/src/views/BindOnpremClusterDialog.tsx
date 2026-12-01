import { useCallback, useState } from 'react'

import { api } from '../api'
import { WizardStepBar } from '../components/ConnectorWizard'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'

import { CredentialStep } from './bind-onprem/credential'
import { ChecksReadout } from './bind-onprem/readout'
import { InstallStep, NameStep } from './bind-onprem/steps'

import type { CredentialSource } from './bind-onprem/credential'
import type { CredentialPreset } from './bind-onprem/persistentCredential'
import type { ConnectionPath } from './bind-onprem/steps'
import type { OnpremCluster, OnpremClusterAccess, OnpremClusterInstall } from '../types'

// Enrolling a Kubernetes cluster we cannot dial: the customer runs one
// outbound-only pod and we watch it arrive.
//
// The order is the point. Naming and installing come first, the credential
// after — so the tunnel is proven with nothing at stake. The check is its own
// step, so a failure names the layer that broke instead of ending the wizard.
const STEPS = [t('Name and path'), t('Install the tunnel'), t('Credential'), t('Check')]

type Props = {
  teamId: string
  onClose: () => void
  onBound: () => void
}

export function BindOnpremClusterDialog({ teamId, onClose, onBound }: Props) {
  const [step, setStep] = useState(0)
  const [label, setLabel] = useState('')
  const [path, setPath] = useState<ConnectionPath>('relay')
  const [source, setSource] = useState<CredentialSource>('own')
  const [preset, setPreset] = useState<CredentialPreset>('full')
  const [busy, setBusy] = useState(false)
  const [cluster, setCluster] = useState<OnpremCluster | null>(null)
  const [install, setInstall] = useState<OnpremClusterInstall | null>(null)
  const [connected, setConnected] = useState(false)
  const [agentVersion, setAgentVersion] = useState<string | null>(null)
  const [kubeconfig, setKubeconfig] = useState('')
  const [access, setAccess] = useState<OnpremClusterAccess | null>(null)

  // Closing after the cluster exists still counts as progress — the operator can
  // come back to a half-finished enrolment rather than starting over.
  const close = useCallback(() => {
    if (busy) return
    if (cluster) onBound()
    onClose()
  }, [busy, cluster, onBound, onClose])

  async function createCluster() {
    const next = label.trim()

    if (!/^[a-z0-9][a-z0-9-]*$/.test(next)) {
      return toast.error(
        t('Use lowercase letters, digits and dashes — the name becomes a kubectl context.'),
      )
    }
    setBusy(true)
    try {
      const result = await api.atlasEnrolOnpremCluster(teamId, next)

      setCluster(result.cluster)
      setInstall(result.install)
      setStep(1)
    } catch (cause) {
      toast.apiError(t('Could not create the cluster'), cause, {
        fallback: t('Check your connection and try again.'),
      })
    } finally {
      setBusy(false)
    }
  }

  async function saveKubeconfig() {
    if (!cluster) return
    const next = kubeconfig.trim()

    if (!next) return toast.error(t('Paste the kubeconfig for the ServiceAccount you created.'))
    setBusy(true)
    setAccess(null)
    setStep(3)
    try {
      await api.atlasSetOnpremClusterKubeconfig(teamId, cluster.id, next)
      // Ask the cluster what the credential can do rather than telling them.
      setAccess(await api.atlasOnpremClusterAccess(teamId, cluster.id))
    } catch (cause) {
      setStep(2)
      toast.apiError(t('Could not use that kubeconfig'), cause, {
        fallback: t('Check that it has a server address, a CA and a token.'),
      })
    } finally {
      setBusy(false)
    }
  }

  // Until the backend can check a kubeconfig without storing it, removing is the honest undo.
  async function removeCluster() {
    if (!cluster) return
    setBusy(true)
    try {
      await api.atlasDeleteOnpremCluster(teamId, cluster.id)
      setCluster(null)
      onClose()
    } catch (cause) {
      toast.apiError(t('Could not remove the cluster'), cause)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open onClose={close} title={t('Connect a Kubernetes cluster')} width={640}>
      <div className="px-5 py-4 text-[13px]">
        <WizardStepBar steps={STEPS} current={step} />

        {step === 0 && (
          <NameStep
            label={label}
            onChange={setLabel}
            path={path}
            onPathChange={setPath}
            onSubmit={() => void createCluster()}
          />
        )}

        {step === 1 && install && cluster && (
          <InstallStep
            teamId={teamId}
            clusterId={cluster.id}
            install={install}
            connected={connected}
            agentVersion={agentVersion}
            onConnected={(version) => {
              setConnected(true)
              setAgentVersion(version)
            }}
          />
        )}

        {step === 2 && cluster && (
          <CredentialStep
            source={source}
            onSourceChange={setSource}
            preset={preset}
            onPresetChange={setPreset}
            kubeconfig={kubeconfig}
            onChange={setKubeconfig}
            namespace={cluster.label}
          />
        )}

        {step === 3 &&
          (access ? (
            <ChecksReadout access={access} />
          ) : (
            <p className="text-secondary text-[12.5px]">{t('Checking…')}</p>
          ))}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line-control px-5 py-3">
        <button
          type="button"
          onClick={close}
          disabled={busy}
          className="px-3 py-1.5 rounded-md text-secondary hover:text-main text-[12.5px] disabled:opacity-50"
        >
          {access?.reachable ? t('Done') : t('Close')}
        </button>
        {step === 0 && (
          <PrimaryButton busy={busy} onClick={() => void createCluster()}>
            {busy ? t('Creating…') : t('Continue')}
          </PrimaryButton>
        )}
        {step === 1 && (
          <PrimaryButton busy={busy} disabled={!connected} onClick={() => setStep(2)}>
            {connected ? t('Continue') : t('Waiting for the tunnel…')}
          </PrimaryButton>
        )}
        {step === 2 && (
          <PrimaryButton busy={busy} onClick={() => void saveKubeconfig()}>
            {t('Save and check access')}
          </PrimaryButton>
        )}
        {step === 3 && access && !access.reachable && (
          <>
            <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={() => void removeCluster()}
            >
              {t('Remove cluster')}
            </Button>
            <PrimaryButton busy={busy} onClick={() => setStep(2)}>
              {t('Edit credential')}
            </PrimaryButton>
          </>
        )}
      </div>
    </Modal>
  )
}

function PrimaryButton({
  busy,
  disabled,
  onClick,
  children,
}: {
  busy?: boolean
  disabled?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button size="sm" type="button" onClick={onClick} disabled={busy || disabled}>
      {children}
    </Button>
  )
}
