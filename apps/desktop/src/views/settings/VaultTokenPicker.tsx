import { Loader2 } from 'lucide-react'
import { useState } from 'react'

import { Avatar } from '../../components/Avatar'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useCurrentUser } from '../../hooks/useCurrentUser'
import { t } from '../../i18n'

import { useAddToVault } from './AddToVault'
import { useVaultTokens } from './vaultTokens'

import type { AgentDevice, VaultRef } from '../../api/device-types'

function AddComputer({ device, teamId }: { device: AgentDevice; teamId: string }) {
  const add = useAddToVault(device, teamId)

  return (
    <>
      <Button size="sm" variant="secondary" onClick={add.open}>
        {t('Add to Vault…')}
      </Button>
      {add.dialog}
    </>
  )
}

/**
 * Picks a token from Vault for a Claude Code runtime. The runtime keeps only which item it is
 * and reads it again on every start, so unsharing the item signs it out.
 */
export function VaultTokenPicker({
  teamId,
  deviceId,
  deviceLabel,
  instanceId,
  device,
  onUse,
}: {
  teamId: string
  deviceId: string
  deviceLabel: string
  /** An added agent; without one, the computer's own. */
  instanceId?: string
  /** Lets a computer outside the vault be added from here. */
  device?: AgentDevice
  /** Signs the runtime in with the token. */
  onUse: (token: VaultRef) => Promise<void>
}) {
  const me = useCurrentUser()?.id
  const query = useVaultTokens(teamId, deviceId, instanceId)
  const [using, setUsing] = useState<string | null>(null)

  async function apply(token: VaultRef) {
    setUsing(`${token.owner}/${token.item}`)
    try {
      await onUse(token)
    } catch (cause) {
      toast.apiError(t('Could not sign in with this token'), cause)
      setUsing(null)
    }
  }

  if (query.isPending)
    return (
      <p className="flex items-center gap-2 text-[13px] text-secondary">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        {t('Looking for tokens…')}
      </p>
    )
  if (query.isError)
    return (
      <>
        <p className="text-[13px] leading-5 text-error">
          {t('Could not read the tokens shared with {computer}.', { computer: deviceLabel })}
        </p>
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          {t('Try again')}
        </Button>
      </>
    )

  const { vaults, tokens } = query.data

  if (tokens.length === 0 && !(me && vaults.includes(me)))
    return (
      <div className="space-y-1.5">
        <p className="text-[13px] text-main">
          {t('{computer} is not in your vault.', { computer: deviceLabel })}
        </p>
        <p className="text-[12.5px] leading-[17px] text-secondary">
          {t(
            'Add it, then approve it from a device already in your vault. It can read only the items you share with it.',
          )}
        </p>
        <div className="flex gap-2 pt-3">
          {device && <AddComputer device={device} teamId={teamId} />}
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {t('Check again')}
          </Button>
        </div>
      </div>
    )

  if (tokens.length === 0)
    return (
      <div className="space-y-1.5">
        <p className="text-[13px] text-main">
          {t('No Claude Code token is shared with {computer}.', { computer: deviceLabel })}
        </p>
        <p className="text-[12.5px] leading-[17px] text-secondary">
          {t(
            'Your vault may hold other secrets, but none of them is a Claude Code token. To add one:',
          )}
        </p>
        <ol className="space-y-2 pt-2 text-[12.5px] text-main">
          {[
            <>
              {t('In a terminal, run')}{' '}
              <code className="rounded bg-state-selected px-1.5 py-0.5 font-mono text-[11.5px]">
                claude setup-token
              </code>
            </>,
            t('Save the token as a Vault item.'),
            t('Share it to this computer.'),
          ].map((text, index) => (
            <li key={index} className="flex items-center gap-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-state-selected text-[11px] font-semibold text-secondary">
                {index + 1}
              </span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
        <div className="pt-3">
          <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
            {t('Check again')}
          </Button>
        </div>
      </div>
    )

  return (
    <>
      <p className="text-[12.5px] text-secondary">
        {t('Showing Claude Code tokens shared to {computer}', { computer: deviceLabel })}
      </p>
      <div className="flex max-h-[180px] flex-col gap-2 overflow-y-auto">
        {tokens.map((token) => {
          const key = `${token.owner}/${token.item}`

          return (
            <button
              key={key}
              type="button"
              disabled={using !== null}
              onClick={() => void apply(token)}
              className="flex w-full items-center gap-2.5 rounded-lg border border-line-control px-3 py-2.5 text-left text-[13px] text-main hover:bg-state-hover disabled:opacity-50"
            >
              <Avatar name={token.ownerName} size={22} className="rounded-full" />
              <span className="min-w-0 flex-1 truncate">{token.item}</span>
              {using === key ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <span className="shrink-0 text-xs text-tertiary">
                  {token.owner === me
                    ? t('Yours')
                    : t('Shared by {name}', { name: token.ownerName })}
                </span>
              )}
            </button>
          )
        })}
      </div>
      <p className="text-xs text-tertiary">
        {t('Nuphos reads the token each time the runtime starts.')}
      </p>
    </>
  )
}
