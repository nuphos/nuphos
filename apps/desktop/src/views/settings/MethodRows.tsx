import { t } from '../../i18n'

import type { SignInMethod } from './ApiKeyEntry'
import type { ApiKeyProvider } from './apiKeyProviders'

/**
 * Picks how to sign in: the provider's account, an API key, (Claude Code) a Vault token, or
 * (a new agent on this computer) the sign-in this computer's own CLI already has.
 */
export function MethodRows({
  provider,
  account,
  vault,
  onChange,
  onOwnSignIn,
}: {
  provider: ApiKeyProvider
  account: string
  vault: boolean
  onChange: (value: SignInMethod) => void
  onOwnSignIn?: () => void
}) {
  const options: { value: SignInMethod | 'own'; label: string; hint?: string }[] = [
    provider === 'claude-code'
      ? {
          value: 'account',
          label: t('{account} account with subscription', { account }),
          hint: t('Pro, Max, Team, or Enterprise'),
        }
      : { value: 'account', label: t('{account} account', { account }) },
    { value: 'key', label: t('API key'), hint: t('API usage billing') },
    ...(vault
      ? [
          {
            value: 'vault' as const,
            label: t('Use a token from Vault'),
            hint: t('Yours or shared with this computer'),
          },
        ]
      : []),
    ...(onOwnSignIn
      ? [
          {
            value: 'own' as const,
            label: t("Use this computer's sign-in"),
            hint: t('Already signed in on this computer'),
          },
        ]
      : []),
  ]

  return (
    <>
      <p className="text-[13px] leading-5 text-secondary">{t('Select login method:')}</p>
      <div className="flex flex-col gap-2">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => (option.value === 'own' ? onOwnSignIn?.() : onChange(option.value))}
            className="flex w-full flex-col gap-0.5 rounded-lg border border-line-control px-4 py-2 text-left hover:bg-state-hover"
          >
            <span className="text-[13px] text-main">{option.label}</span>
            {option.hint && <span className="text-xs text-tertiary">{option.hint}</span>}
          </button>
        ))}
      </div>
    </>
  )
}
