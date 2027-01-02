import { t } from '../../../i18n'
import { inputClasses } from '../../../views/settings/styles'
import { VaultSharePicker } from '../../../views/settings/VaultSharePicker'
import { Checkbox } from '../../ui/checkbox'

import type { useSecretVault } from './useSecretVault'

/** Offers to keep the secret typed into a card in the person's own Vault too. */
export function SecretVaultSave({
  vault,
  disabled,
}: {
  vault: ReturnType<typeof useSecretVault>
  disabled: boolean
}) {
  return (
    <div className="mt-2.5 flex flex-col gap-2">
      <label className="flex w-fit items-center gap-2 text-[12.5px] text-secondary">
        <Checkbox checked={vault.on} disabled={disabled} onCheckedChange={vault.setOn} />
        {t('Also save to my Vault')}
      </label>
      {vault.on && <VaultTarget vault={vault} disabled={disabled} />}
    </div>
  )
}

/** The item's name and the computers that can read it, or why this computer cannot save one. */
function VaultTarget({ vault, disabled }: Parameters<typeof SecretVaultSave>[0]) {
  const note = 'text-[11.5px] text-tertiary'
  const caption = 'mb-1 block text-[12px] text-tertiary'

  if (vault.failed) return <p className={note}>{t('Couldn’t load your vault.')}</p>
  if (vault.loading) return <p className={note}>{t('Checking Nuphos Vault…')}</p>
  if (!vault.thisDevice || !vault.enrolled)
    return (
      <p className={note}>
        {vault.thisDevice
          ? t('Waiting for Vault approval')
          : t('Add this computer to your vault in Settings → Account → Vault first.')}
      </p>
    )

  return (
    <fieldset className="contents" disabled={disabled}>
      <label>
        <span className={caption}>{t('Vault item name')}</span>
        <input
          aria-invalid={vault.taken || vault.invalid || undefined}
          className={`${inputClasses} font-mono`}
          value={vault.name}
          maxLength={128}
          onChange={(event) => vault.setName(event.target.value)}
        />
      </label>
      {vault.taken && (
        <p className="text-[11.5px] text-status-danger">
          {t('Your vault already has an item with this name. Choose another name.')}
        </p>
      )}
      {vault.invalid && (
        <p className="text-[11.5px] text-status-danger">
          {t(
            'Use letters, numbers, dots, underscores or hyphens, starting with a letter or number.',
          )}
        </p>
      )}
      <div>
        <p className={caption}>{t('Shared with')}</p>
        <VaultSharePicker
          variant="field"
          devices={vault.devices}
          thisDeviceId={vault.thisDevice.id}
          chosen={vault.deviceIds}
          shared={[]}
          onChange={vault.setPicked}
          onReplaceValue={() => {
            // A new item: its value is the one typed into the card.
          }}
        />
      </div>
      <p className={note}>
        {t('Anyone who can use a computer you share with can read this item.')}
      </p>
    </fieldset>
  )
}
