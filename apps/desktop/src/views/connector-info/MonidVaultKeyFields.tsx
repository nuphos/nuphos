import clsx from 'clsx'
import { Eye, EyeOff } from 'lucide-react'

import { AppSelect } from '../../components/ui/select'
import { t } from '../../i18n'
import { inputClasses } from '../settings/styles'
import { VaultSharePicker } from '../settings/VaultSharePicker'

import type { VaultDevice, VaultItemSummary } from '../../types/vault'

export function MonidVaultKeyFields({
  mode,
  onModeChange,
  items,
  label,
  onLabelChange,
  apiKey,
  onApiKeyChange,
  showKey,
  onToggleShowKey,
  vaultNameInput,
  onVaultNameChange,
  nameTaken,
  selectedExistingItem,
  onExistingItemChange,
  devices,
  thisDeviceId,
  chosenDevices,
  onChosenDevicesChange,
}: {
  mode: 'new' | 'existing'
  onModeChange: (mode: 'new' | 'existing') => void
  items: VaultItemSummary[]
  label: string
  onLabelChange: (value: string) => void
  apiKey: string
  onApiKeyChange: (value: string) => void
  showKey: boolean
  onToggleShowKey: () => void
  vaultNameInput: string
  onVaultNameChange: (value: string) => void
  nameTaken: boolean
  selectedExistingItem: string
  onExistingItemChange: (value: string) => void
  devices: VaultDevice[]
  thisDeviceId: string
  chosenDevices: string[]
  onChosenDevicesChange: (ids: string[]) => void
}) {
  return (
    <>
      {items.length > 0 && (
        <div
          role="radiogroup"
          aria-label={t('API key source')}
          className="grid grid-cols-2 gap-1 rounded-lg bg-surface-sunken p-1"
        >
          {(['new', 'existing'] as const).map((choice) => (
            <button
              key={choice}
              type="button"
              role="radio"
              aria-checked={mode === choice}
              onClick={() => onModeChange(choice)}
              className={clsx(
                'rounded-md px-2.5 py-1.5 text-[12px] font-medium transition-colors',
                mode === choice
                  ? 'bg-surface text-main shadow-sm'
                  : 'text-secondary hover:text-main',
              )}
            >
              {choice === 'new' ? t('New API key') : t('Existing Vault item')}
            </button>
          ))}
        </div>
      )}

      <label className="block space-y-1">
        <span className="text-[12px] font-medium text-main">{t('Label')}</span>
        <input
          type="text"
          value={label}
          maxLength={100}
          placeholder={t('e.g. Acme Monid')}
          onChange={(e) => onLabelChange(e.target.value)}
          className={inputClasses}
        />
      </label>

      {mode === 'new' ? (
        <>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-main">{t('Monid API key')}</span>
            <span className="relative block">
              <input
                type={showKey ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                placeholder={t('Paste your Monid API key')}
                onChange={(e) => onApiKeyChange(e.target.value)}
                className={clsx(inputClasses, 'pr-10 font-mono')}
              />
              <button
                type="button"
                aria-label={showKey ? t('Hide key') : t('Show key')}
                onClick={onToggleShowKey}
                className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-tertiary hover:text-main"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-main">{t('Vault item name')}</span>
            <input
              type="text"
              value={vaultNameInput}
              maxLength={128}
              aria-invalid={nameTaken || undefined}
              onChange={(e) => onVaultNameChange(e.target.value)}
              className={clsx(inputClasses, 'font-mono', nameTaken && 'border-danger')}
            />
            {nameTaken ? (
              <span className="block text-[11.5px] text-danger">
                {t(
                  'A Vault item with this name already exists. Choose a different name or switch to Existing Vault item.',
                )}
              </span>
            ) : (
              <span className="block text-[11.5px] text-tertiary">
                {t('Letters, numbers, dots, underscores, or hyphens. Saved in your Nuphos Vault.')}
              </span>
            )}
          </label>

          <div className="space-y-1">
            <p className="text-[12px] font-medium text-main">{t('Share key with computers')}</p>
            <VaultSharePicker
              variant="field"
              devices={devices}
              thisDeviceId={thisDeviceId}
              chosen={chosenDevices}
              shared={[]}
              onChange={onChosenDevicesChange}
              onReplaceValue={() => {
                // New Vault item: value comes directly from the API key input above.
              }}
            />
          </div>
        </>
      ) : (
        <div className="space-y-1">
          <span className="text-[12px] font-medium text-main">{t('Vault item')}</span>
          <AppSelect
            value={selectedExistingItem}
            onValueChange={onExistingItemChange}
            ariaLabel={t('Vault item')}
            options={items.map((item) => ({ value: item.name, label: item.name }))}
            triggerClassName="w-full font-mono"
          />
          <span className="block text-[11.5px] text-tertiary">
            {t('Ensure this Vault item is shared with the computers that run your conversations.')}
          </span>
        </div>
      )}
    </>
  )
}
