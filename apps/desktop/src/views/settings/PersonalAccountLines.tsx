import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

import type { PersonalCredential } from '../../types'

// The login is styled, so split one sentence around it.
const CONNECTED_AS = t('Connected as {login}').split('{login}')

/**
 * The accounts connected for one provider, each with a Disconnect of its own. One the provider
 * refused says so and offers Reconnect, which signs in again over the same account.
 */
export function PersonalAccountLines({
  accounts,
  busy,
  canAddMore,
  onDisconnect,
  onReconnect,
  onConnectAnother,
}: {
  accounts: PersonalCredential[]
  busy: boolean
  canAddMore: boolean
  onDisconnect: (account: PersonalCredential) => void
  onReconnect: (account: PersonalCredential) => void
  onConnectAnother: () => void
}) {
  return (
    <div className="t-collapse" data-open={accounts.length > 0}>
      <div className="t-collapse-inner px-px pb-px">
        {accounts.map((account) => (
          <div key={account.id} className="mt-1.5 flex items-center gap-2">
            <p className="flex min-w-0 flex-1 text-[12.5px] text-secondary">
              <span className="truncate" title={account.login}>
                {account.status === 'reconnect_required' ? (
                  <span className="font-medium text-main">{account.login}</span>
                ) : (
                  <>
                    {CONNECTED_AS[0]}
                    <span className="font-medium text-main">{account.login}</span>
                    {CONNECTED_AS[1]}
                  </>
                )}
                {account.workspaceName && ` · ${account.workspaceName}`}
              </span>
              {account.status === 'reconnect_required' && (
                <span className="shrink-0 whitespace-pre text-status-attention">
                  {' '}
                  · {t('Reconnect required')}
                </span>
              )}
            </p>
            {account.status === 'reconnect_required' && (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                aria-label={t('Reconnect {name}', { name: account.login })}
                onClick={() => onReconnect(account)}
              >
                {t('Reconnect')}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              aria-label={t('Disconnect {name}', { name: account.login })}
              onClick={() => onDisconnect(account)}
            >
              {t('Disconnect')}
            </Button>
          </div>
        ))}
        {canAddMore && accounts.length > 0 && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="mt-2"
            disabled={busy}
            onClick={onConnectAnother}
          >
            {t('Connect another account')}
          </Button>
        )}
      </div>
    </div>
  )
}
