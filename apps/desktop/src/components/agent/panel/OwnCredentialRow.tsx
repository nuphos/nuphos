import { Fragment } from 'react'

import { CloudLogo } from '../../CloudLogo'
import { MenuCheckboxItem } from '../../ui/menu'

import { OwnAccountLabel } from './OwnAccountLabel'
import { OwnAccountReconnectItems } from './OwnAccountReconnectItems'
import { setPersonalOnly } from './personalIdentity'

import type { CredentialSelectorControl } from './credentialSections'
import type { PersonalCredential, PersonalCredentialProvider } from '../../../types'

/** The member's own credential is what the agent may use as itself, binding or not. */
export function OwnCredentialRow({
  provider,
  value,
  personal,
  ownCredentials,
  onChange,
}: {
  provider: PersonalCredentialProvider
  value: CredentialSelectorControl['value']
  personal: PersonalCredential[] | null
  ownCredentials: {
    provider: PersonalCredentialProvider
    login: string
    status?: 'connected' | 'reconnect_required'
  }[]
  onChange: CredentialSelectorControl['onChange']
}) {
  const own = personal ? ownCredentials.filter((c) => c.provider === provider) : []

  if (own.length === 0) return null

  return (
    <Fragment>
      <MenuCheckboxItem
        checked={(value.personalCredentialIds ?? []).includes(provider)}
        onCheckedChange={(checked) => onChange(setPersonalOnly(value, provider, checked))}
      >
        <span className="flex min-w-0 items-center gap-2">
          <CloudLogo provider={provider} size={14} />
          <OwnAccountLabel provider={provider} accounts={own} />
        </span>
      </MenuCheckboxItem>
      <OwnAccountReconnectItems provider={provider} own={own} personal={personal ?? []} />
    </Fragment>
  )
}
