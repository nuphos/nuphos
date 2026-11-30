import { useState } from 'react'

import { api } from '../../api'
import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'

import { VaultTokenPicker } from './VaultTokenPicker'
import { useVaultTokens, vaultTokensKey } from './vaultTokens'

import type { VaultRef } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** How a Claude Code runtime signed in with a Vault token reads it, with a way to change it. */
export function VaultTokenSection({
  teamId,
  instance,
  edit,
}: {
  teamId: string
  instance: RuntimeInstance
  /** Opens a sign-in with the account or an API key instead; false for who cannot edit it. */
  edit: false | ((open: true) => void)
}) {
  const { deviceId = '', deviceLabel = '', instanceId = '' } = instance.local ?? {}

  const me = useCurrentUser()?.id
  const query = useVaultTokens(
    teamId,
    deviceId,
    instanceId,
    edit !== false && instance.provider === 'claude-code' && instanceId !== '',
  )
  const [choosing, setChoosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const { data } = query
  const current = data?.current

  if (!data || !current) return null
  const token = data.tokens.find(
    (each) => each.owner === current.owner && each.item === current.item,
  )

  async function apply(next: VaultRef | null) {
    await api.boxUseVaultToken(deviceId, teamId, instanceId, next)
    await queryClient.invalidateQueries({ queryKey: vaultTokensKey(deviceId, instanceId) })
  }

  async function signIn() {
    setBusy(true)
    try {
      await apply(null)
      if (edit) edit(true)
    } catch (cause) {
      toast.apiError(t('Could not sign in'), cause)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-start justify-between gap-4 px-5 py-4">
      <div className="min-w-0 max-w-[420px] space-y-0.5">
        <div className="text-[13px] font-medium text-main">{t('Vault token')}</div>
        {token ? (
          <p className="text-[12.5px] leading-[17px] text-secondary">
            {token.owner === me
              ? t(
                  'Signed in with your {item}. Nuphos reads it from Vault each time this runtime starts.',
                  {
                    item: token.item,
                  },
                )
              : t(
                  'Signed in with {name}’s {item}. Nuphos reads it from Vault each time this runtime starts.',
                  { name: token.ownerName, item: token.item },
                )}
          </p>
        ) : (
          <p role="alert" className="text-[12.5px] leading-[17px] text-error">
            {t(
              '{item} is no longer shared with {computer}, so this runtime can’t sign in. Choose another token or sign in with Claude.',
              { item: current.item, computer: deviceLabel },
            )}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setChoosing(true)}>
          {token ? t('Change') : t('Choose token')}
        </Button>
        {!token && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void signIn()}>
            {t('Sign in')}
          </Button>
        )}
      </div>
      {choosing && (
        <Modal
          open
          onClose={() => setChoosing(false)}
          title={t('Choose a token from Vault')}
          description={deviceLabel}
          closeOnBackdrop={false}
          footer={
            <div className="flex justify-end px-5 py-3">
              <Button size="sm" variant="secondary" onClick={() => setChoosing(false)}>
                {t('Cancel')}
              </Button>
            </div>
          }
        >
          <div className="space-y-4 p-5">
            <VaultTokenPicker
              teamId={teamId}
              deviceId={deviceId}
              deviceLabel={deviceLabel}
              instanceId={instanceId}
              onUse={async (next) => {
                await apply(next)
                setChoosing(false)
                toast.success(t('Vault token changed'))
              }}
            />
          </div>
        </Modal>
      )}
    </div>
  )
}
