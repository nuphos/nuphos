import { CloudLogo } from '../../CloudLogo'
import { MenuCheckboxItem } from '../../ui/menu'

import { personalIdentityRow, setPersonalIdentity } from './personalIdentity'

import type { CredentialSelectorControl } from './credentialSections'
import type { PersonalCredential, PersonalCredentialProvider } from '../../../types'

// Whether the agent acts as the member or as the team on this provider. It sits under
// the provider's bindings and counts like them.
export function PersonalIdentityItem({
  provider,
  accounts,
  value,
  onChange,
}: {
  provider: PersonalCredentialProvider
  accounts: Pick<PersonalCredential, 'provider' | 'login'>[]
  value: CredentialSelectorControl['value']
  onChange: CredentialSelectorControl['onChange']
}) {
  const row = personalIdentityRow(provider, accounts, value)

  if (!row) return null

  return (
    <MenuCheckboxItem
      checked={row.checked}
      onCheckedChange={(checked) => onChange(setPersonalIdentity(value, provider, checked))}
    >
      <span className="flex min-w-0 items-center gap-2">
        <CloudLogo provider={provider} size={14} />
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-main">{row.label}</span>
      </span>
    </MenuCheckboxItem>
  )
}
