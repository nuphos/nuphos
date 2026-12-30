import { useState } from 'react'

import { api, parseAtlasError } from '../api'
import { Modal } from '../components/Modal'
import { Button } from '../components/ui/button'
import { t } from '../i18n'

import type { DeploymentItem } from '../types'
import type { FormEvent } from 'react'

export function ScaleDeploymentDialog({
  target,
  onClose,
}: {
  target: { deployment: DeploymentItem; context: string }
  onClose: () => void
}) {
  const currentReplicas = desiredReplicasFromReady(target.deployment.ready)
  const [replicas, setReplicas] = useState(String(currentReplicas))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = replicas.trim()
    const nextReplicas = Number(trimmed)

    if (trimmed === '' || !Number.isInteger(nextReplicas) || nextReplicas < 0) {
      setError(t('Replicas must be a non-negative integer.'))

      return
    }
    setSaving(true)
    setError(null)
    try {
      await api.scaleDeployment(
        target.context,
        target.deployment.namespace,
        target.deployment.name,
        nextReplicas,
      )
      onClose()
    } catch (e) {
      setError(e instanceof Error ? parseAtlasError(e).message : t('Failed to scale deployment.'))
      setSaving(false)
    }
  }

  return (
    <Modal
      open
      title={t('Scale deployment')}
      description={`${target.deployment.namespace}/${target.deployment.name}`}
      onClose={onClose}
      width={360}
    >
      <form onSubmit={(event) => void submit(event)} className="p-4 space-y-4">
        <label className="block">
          <span className="block text-[12px] text-tertiary mb-1.5">{t('Replicas')}</span>
          <input
            autoFocus
            type="number"
            min={0}
            step={1}
            value={replicas}
            onChange={(event) => setReplicas(event.target.value)}
            className="h-9 w-full rounded-md border border-line-control bg-surface px-2.5 text-[13px] text-main outline-none focus:border-line-focus"
          />
        </label>
        {error && <div className="text-[12.5px] text-error">{error}</div>}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-md text-[12.5px] text-secondary hover:bg-state-hover hover:text-main"
          >
            {t('Cancel')}
          </button>
          <Button size="sm" type="submit" disabled={saving}>
            {saving ? t('Scaling...') : t('Scale')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

export function BulkScaleDialog({
  count,
  onClose,
  onApply,
}: {
  count: number
  onClose: () => void
  onApply: (replicas: number) => Promise<void> | void
}) {
  const [replicas, setReplicas] = useState('1')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const trimmed = replicas.trim()
    const next = Number(trimmed)

    if (trimmed === '' || !Number.isInteger(next) || next < 0) {
      setError(t('Replicas must be a non-negative integer.'))

      return
    }
    setSaving(true)
    setError(null)
    await onApply(next)
  }

  return (
    <Modal
      open
      title={t('Scale deployments')}
      description={
        count === 1
          ? t('Set replicas for {n} selected deployment', { n: count })
          : t('Set replicas for {n} selected deployments', { n: count })
      }
      onClose={onClose}
      width={360}
    >
      <form onSubmit={(event) => void submit(event)} className="p-4 space-y-4">
        <label className="block">
          <span className="block text-[12px] text-tertiary mb-1.5">{t('Replicas')}</span>
          <input
            autoFocus
            type="number"
            min={0}
            step={1}
            value={replicas}
            onChange={(event) => setReplicas(event.target.value)}
            className="h-9 w-full rounded-md border border-line-control bg-surface px-2.5 text-[13px] text-main outline-none focus:border-line-focus"
          />
        </label>
        {error && <div className="text-[12.5px] text-error">{error}</div>}
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-md text-[12.5px] text-secondary hover:bg-state-hover hover:text-main"
          >
            {t('Cancel')}
          </button>
          <Button size="sm" type="submit" disabled={saving}>
            {saving ? t('Scaling...') : t('Scale')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

function desiredReplicasFromReady(ready: string): number {
  const desired = Number(ready.split('/')[1])

  return Number.isFinite(desired) && desired >= 0 ? desired : 0
}
