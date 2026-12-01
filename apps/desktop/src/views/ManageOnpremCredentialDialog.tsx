import { useState } from 'react'

import { api } from '../api'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { t } from '../i18n'

import { CredentialStep } from './bind-onprem/credential'
import { ChecksReadout } from './bind-onprem/readout'

import type { CredentialSource } from './bind-onprem/credential'
import type { CredentialPreset } from './bind-onprem/persistentCredential'

import type { OnpremCluster, OnpremClusterAccess } from '../types'

export function ManageOnpremCredentialDialog({
  teamId,
  cluster,
  onClose,
  onSaved,
}: {
  teamId: string
  cluster: OnpremCluster
  onClose: () => void
  onSaved: () => void
}) {
  const [source, setSource] = useState<CredentialSource>('own')
  const [preset, setPreset] = useState<CredentialPreset>('full')
  const [kubeconfig, setKubeconfig] = useState('')
  const [access, setAccess] = useState<OnpremClusterAccess | null>(null)
  const [busy, setBusy] = useState(false)

  async function save() {
    const next = kubeconfig.trim()

    if (!next) return toast.error(t('Paste the kubeconfig printed by the command above.'))
    setBusy(true)
    try {
      await api.atlasSetOnpremClusterKubeconfig(teamId, cluster.id, next)
      setAccess(await api.atlasOnpremClusterAccess(teamId, cluster.id))
      onSaved()
    } catch (cause) {
      toast.apiError(t('Could not update the cluster credential'), cause, {
        fallback: t('Check that the kubeconfig has a server address, CA and ServiceAccount token.'),
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={t('Manage {name} access', { name: cluster.label })}
      width={640}
    >
      <div className="px-5 py-4 text-[13px]">
        {access ? (
          <ChecksReadout access={access} />
        ) : (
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
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-line-control px-5 py-3">
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="px-3 py-1.5 rounded-md text-secondary hover:text-main text-[12.5px] disabled:opacity-50"
        >
          {access?.reachable ? t('Done') : t('Close')}
        </button>
        {!access?.reachable && (
          <Button size="sm" type="button" onClick={() => void save()} disabled={busy}>
            {busy ? t('Checking…') : t('Save and check access')}
          </Button>
        )}
      </div>
    </Modal>
  )
}
