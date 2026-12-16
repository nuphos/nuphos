import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Eye, EyeOff, Loader2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { AppSelect } from '../../components/ui/select'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { shareFromAllowList } from '../../lib/bindingShare'
import { suggestVaultItemName } from '../../lib/managedConnectorFormat'
import { queryKeys } from '../../lib/query/keys'
import { vaultItemsQuery, vaultStatusQuery } from '../../lib/query/vault'
import { BindShareField } from '../bind-account/share-field'
import { inputClasses } from '../settings/styles'
import { VaultSharePicker } from '../settings/VaultSharePicker'

import { VaultEnrollCard } from './MonidVaultEnrollCard'

import type { VaultDevice, VaultItemSummary } from '../../types/vault'

const VAULT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function MonidVaultBindDialog({
  open,
  teamId,
  userId,
  onClose,
  onConnected,
  onOpenSettingsSection,
}: {
  open: boolean
  teamId: string
  userId: string
  onClose: () => void
  onConnected: () => void
  onOpenSettingsSection?: (section: string) => void
}) {
  const queryClient = useQueryClient()
  const statusQuery = useQuery({ ...vaultStatusQuery(userId), enabled: open && Boolean(userId) })
  const status = statusQuery.data
  const selfDevice = status?.devices.find((device) => device.id === status.thisDeviceId) ?? null
  const enrolled = selfDevice?.state === 'enrolled'
  const itemsQuery = useQuery({ ...vaultItemsQuery(userId), enabled: open && enrolled })

  const [mode, setMode] = useState<'new' | 'existing'>('new')
  const [label, setLabel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [customItemName, setCustomItemName] = useState<string | null>(null)
  const [existingItemName, setExistingItemName] = useState('')
  const [pickedDevices, setPickedDevices] = useState<string[] | null>(null)
  const [shareList, setShareList] = useState<string[] | null>(null)
  const [defaultShareList, setDefaultShareList] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)

  const items: VaultItemSummary[] = itemsQuery.data ?? []
  const devices: VaultDevice[] = status?.devices ?? []
  const thisDeviceId = enrolled && status?.thisDeviceId ? status.thisDeviceId : ''
  const itemName =
    mode === 'existing'
      ? existingItemName || items[0]?.name || ''
      : (customItemName ?? suggestVaultItemName(label)).trim()
  const existingItem = items.find((item) => item.name === itemName)
  const chosenDevices =
    pickedDevices ?? existingItem?.deviceIds ?? (thisDeviceId ? [thisDeviceId] : [])

  const enroll = useMutation({
    mutationFn: () => api.vaultEnroll(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.vault(userId) }),
    onError: (err) => toast.apiError(t('Could not add this computer to your vault'), err),
  })

  function resetAndClose() {
    if (submitting) return
    setMode('new')
    setLabel('')
    setApiKey('')
    setShowKey(false)
    setCustomItemName(null)
    setExistingItemName('')
    setPickedDevices(null)
    setShareList(null)
    onClose()
  }

  const canSubmit =
    enrolled &&
    !submitting &&
    label.trim().length > 0 &&
    VAULT_NAME_RE.test(itemName) &&
    (mode === 'existing'
      ? Boolean(existingItem)
      : apiKey.trim().length > 0 && chosenDevices.length > 0)

  async function handleSubmit(e: React.SyntheticEvent) {
    e.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    try {
      if (mode === 'new') {
        await api.vaultSet(itemName, apiKey.trim(), chosenDevices, existingItem?.updatedAt ?? null)
        await queryClient.invalidateQueries({ queryKey: queryKeys.vaultItems(userId) })
      }
      await api.atlasBindMonidIntegration(
        teamId,
        label.trim(),
        itemName,
        shareFromAllowList(shareList ?? defaultShareList),
      )
      toast.success(t('Connected {name}', { name: label.trim() }))
      onConnected()
      setSubmitting(false)
      resetAndClose()
    } catch (err) {
      setSubmitting(false)
      toast.apiError(t('Could not connect {name}', { name: 'Monid' }), err)
    }
  }

  return (
    <Modal
      open={open}
      onClose={resetAndClose}
      title={t('Connect Monid API key')}
      width={480}
      footer={
        enrolled ? (
          <div className="flex items-center justify-end gap-2 border-t border-line-control/55 bg-state-selected px-5 py-3">
            <Button type="button" size="sm" variant="secondary" onClick={resetAndClose}>
              {t('Cancel')}
            </Button>
            <Button type="submit" form="monid-vault-bind-form" size="sm" disabled={!canSubmit}>
              {submitting ? t('Connecting…') : t('Connect')}
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="px-6 pb-4 pt-2">
        <p className="text-[12.5px] leading-relaxed text-secondary">
          {t(
            'Your Monid API key is saved end-to-end encrypted in your Nuphos Vault. Nuphos servers never see or store the raw key.',
          )}
        </p>

        {statusQuery.isPending ? (
          <div className="flex items-center gap-2 py-8 text-[13px] text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t('Checking Nuphos Vault…')}
          </div>
        ) : !enrolled ? (
          <VaultEnrollCard
            status={status}
            enrolling={enroll.isPending}
            onEnroll={() => enroll.mutate()}
            onOpenVault={
              onOpenSettingsSection
                ? () => {
                    resetAndClose()
                    onOpenSettingsSection('account.vault')
                  }
                : undefined
            }
          />
        ) : (
          <form
            id="monid-vault-bind-form"
            className="mt-4 space-y-3.5"
            onSubmit={(e) => void handleSubmit(e)}
          >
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
                    onClick={() => setMode(choice)}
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
                onChange={(e) => setLabel(e.target.value)}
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
                      onChange={(e) => setApiKey(e.target.value)}
                      className={clsx(inputClasses, 'pr-10 font-mono')}
                    />
                    <button
                      type="button"
                      aria-label={showKey ? t('Hide key') : t('Show key')}
                      onClick={() => setShowKey((prev) => !prev)}
                      className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-tertiary hover:text-main"
                    >
                      {showKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </span>
                </label>

                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-main">{t('Vault item name')}</span>
                  <input
                    type="text"
                    value={customItemName ?? suggestVaultItemName(label)}
                    maxLength={128}
                    onChange={(e) => {
                      setCustomItemName(e.target.value)
                      setPickedDevices(null)
                    }}
                    className={clsx(inputClasses, 'font-mono')}
                  />
                  <span className="block text-[11.5px] text-tertiary">
                    {t(
                      'Letters, numbers, dots, underscores, or hyphens. Saved in your Nuphos Vault.',
                    )}
                  </span>
                </label>

                <div className="space-y-1">
                  <p className="text-[12px] font-medium text-main">
                    {t('Share key with computers')}
                  </p>
                  <VaultSharePicker
                    variant="field"
                    devices={devices}
                    thisDeviceId={thisDeviceId}
                    chosen={chosenDevices}
                    shared={existingItem?.deviceIds ?? []}
                    onChange={setPickedDevices}
                    onReplaceValue={() => {
                      // Replaced directly via the API key field above.
                    }}
                  />
                </div>
              </>
            ) : (
              <div className="space-y-1">
                <span className="text-[12px] font-medium text-main">{t('Vault item')}</span>
                <AppSelect
                  value={itemName}
                  onValueChange={setExistingItemName}
                  ariaLabel={t('Vault item')}
                  options={items.map((item) => ({ value: item.name, label: item.name }))}
                  triggerClassName="w-full font-mono"
                />
                <span className="block text-[11.5px] text-tertiary">
                  {t(
                    'Ensure this Vault item is shared with the computers that run your conversations.',
                  )}
                </span>
              </div>
            )}

            <BindShareField
              teamId={teamId}
              provider="monid"
              value={shareList}
              onChange={setShareList}
              onDefaultChange={setDefaultShareList}
            />
          </form>
        )}
      </div>
    </Modal>
  )
}
