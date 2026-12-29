import { RefreshCw } from 'lucide-react'

import { t } from '../../../i18n'
import { connectPersonalCredential } from '../../../views/settings/personalCredentials'
import { MenuItem } from '../../ui/menu'

import type { PersonalCredential, PersonalCredentialProvider } from '../../../types'

/**
 * A Reconnect under the member's own row for each account the provider refused. It signs in
 * again over the same grant, so a Google one goes to the team that issued it.
 */
export function OwnAccountReconnectItems({
  provider,
  own,
  personal,
}: {
  provider: PersonalCredentialProvider
  own: { login: string; status?: PersonalCredential['status'] }[]
  personal: PersonalCredential[]
}) {
  const refused = own.flatMap((account) => {
    const credential = personal.find(
      (c) =>
        c.provider === provider && c.login === account.login && c.status === 'reconnect_required',
    )

    return account.status === 'reconnect_required' && credential ? [credential] : []
  })

  return refused.map((credential) => (
    <MenuItem
      key={credential.id}
      icon={<RefreshCw className="h-3.5 w-3.5" />}
      hint={t('Reconnect required')}
      onClick={() => void connectPersonalCredential(provider, credential.teamId ?? undefined)}
    >
      <span className="block truncate text-[12.5px] text-status-attention">
        {t('Reconnect {name}', { name: credential.login })}
      </span>
    </MenuItem>
  ))
}
