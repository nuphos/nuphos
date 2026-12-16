import { Lock } from 'lucide-react'

import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import type { VaultStatus } from '../../types/vault'

export function VaultEnrollCard({
  status,
  enrolling,
  onEnroll,
  onOpenVault,
}: {
  status: VaultStatus | undefined
  enrolling: boolean
  onEnroll: () => void
  onOpenVault?: () => void
}) {
  const self = status?.devices.find((device) => device.id === status.thisDeviceId) ?? null
  const pending = self?.state === 'pending'

  return (
    <div className="mt-4 space-y-3 rounded-xl border border-line-control/70 bg-surface p-4">
      <div className="flex items-center gap-2 text-[13px] font-medium text-main">
        <Lock className="h-4 w-4 text-tertiary" />
        {pending
          ? t('Waiting for Vault approval')
          : t('Set up Nuphos Vault on this computer first')}
      </div>
      <p className="text-[12.5px] leading-relaxed text-secondary">
        {pending
          ? t(
              'Approve this computer from a device already in your vault and check that it shows this fingerprint:',
            )
          : t(
              'Add this computer to your vault so it can encrypt your Monid API key locally before connecting.',
            )}
      </p>
      {pending && (
        <p className="rounded-md bg-surface-sunken px-3 py-2 font-mono text-[12px] text-main">
          {self.fingerprint}
        </p>
      )}
      <div className="flex flex-wrap gap-2 pt-1">
        {!pending && (
          <Button size="sm" disabled={enrolling} onClick={onEnroll}>
            {t('Add this computer to Vault')}
          </Button>
        )}
        {onOpenVault && (
          <Button size="sm" variant="secondary" onClick={onOpenVault}>
            {t('Open Vault settings')}
          </Button>
        )}
      </div>
    </div>
  )
}
