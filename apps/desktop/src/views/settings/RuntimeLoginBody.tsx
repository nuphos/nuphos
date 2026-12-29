import { Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { api } from '../../api'
import { Button } from '../../components/ui/button'
import { t } from '../../i18n'
import { queryClient } from '../../lib/query/client'
import { agentProvider } from '../../types/runtime'

import { AnsweredRows } from './AnsweredRows'
import { ApiKeyEntry, KeyRejected, Note, RemoveKey } from './ApiKeyEntry'
import { signsInWithApiKey } from './apiKeyProviders'
import { BrowserCodeEntry } from './BrowserCodeEntry'
import { DeviceCode } from './DeviceCode'
import { MethodRows } from './MethodRows'
import { answered } from './runtimeLogin'
import { RuntimeLoginStep } from './RuntimeLoginStep'
import { SetupSteps } from './SetupSteps'
import { VaultTokenPicker } from './VaultTokenPicker'
import { vaultTokensKey } from './vaultTokens'

import type { SignInMethod } from './ApiKeyEntry'
import type { Answered } from './runtimeLogin'
import type { RuntimeLogin } from './useRuntimeLogin'
import type { AgentDevice } from '../../api/device-types'
import type { RuntimeInstance } from '../../types/runtime'

/** A way to sign in other than the one shown above it. */
function OtherWay({
  text,
  action,
  onClick,
}: {
  text: string
  action: string
  onClick: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-line-control/60 pt-4">
      <p className="text-xs leading-relaxed text-tertiary">{text}</p>
      <Button size="sm" variant="secondary" type="button" className="shrink-0" onClick={onClick}>
        {action}
      </Button>
    </div>
  )
}

/** What a team agent's sign-in shows right now; the surrounding dialog or panel owns the actions. */
export function RuntimeLoginBody({
  teamId,
  instance,
  state,
  current,
  device,
  onSignOut,
  onVault,
  onOwnSignIn,
  onTerminal,
}: {
  teamId: string
  instance: RuntimeInstance
  state: RuntimeLogin
  /** The runtime's computer, so one outside the vault can be added from the Vault token picker. */
  device?: AgentDevice
  /** Offers a Claude Code token from Vault; called once the runtime uses the chosen one. */
  onVault?: () => void
  /** Offers this computer's own sign-in in place of signing in the new runtime. */
  onOwnSignIn?: () => void
  /** Offers the CLI's own sign-in wizard in a terminal, which takes sign-ins the dialog cannot. */
  onTerminal?: () => void
  /** How it is signed in now, when it is. */
  current?: SignInMethod
  /** Signs out of the API key; `switching` when an account sign-in follows. */
  onSignOut?: (switching: boolean) => Promise<void>
}) {
  const { login, error, awaiting, authorizationUrl, verificationUri, failed, keyable } = state
  const { method, setMethod } = state
  // The attempt a key went to; a new attempt starts over.
  const [keyFor, setKeyFor] = useState<string | null>(null)
  const [ignoredFor, setIgnoredFor] = useState<string | null>(null)
  const keySent = login !== null && keyFor === login.attemptId
  const keyIgnored = keySent && ignoredFor === keyFor
  // What this attempt was already asked; a new attempt asks again.
  const [answers, setAnswers] = useState<{ attemptId: string; rows: Answered[] } | null>(null)
  const rows = answers && answers.attemptId === login?.attemptId ? answers.rows : []
  const { account } = agentProvider(instance.provider)

  // A runtime from before API keys ignores one and keeps waiting for its account sign-in.
  useEffect(() => {
    if (!keySent || !awaiting) return
    const timer = setTimeout(() => setIgnoredFor(keyFor), 60_000)

    return () => clearTimeout(timer)
  }, [keySent, awaiting, keyFor])

  const signIn =
    awaiting && login?.step ? (
      <>
        <AnsweredRows
          rows={rows}
          onChange={() => void state.cancel().then((cancelled) => cancelled && state.restart())}
        />
        <RuntimeLoginStep
          key={JSON.stringify(login.step)}
          step={login.step}
          submitted={login.codeSubmitted === true}
          onSubmit={async (answer) => {
            const step = login.step

            await state.submitCode(answer)
            const row = step && answered(step, answer)

            if (row) setAnswers({ attemptId: login.attemptId, rows: [...rows, row] })
          }}
        />
      </>
    ) : authorizationUrl && login ? (
      <BrowserCodeEntry
        provider={instance.provider}
        url={authorizationUrl}
        submitted={login.codeSubmitted === true}
        onSubmit={state.submitCode}
      />
    ) : awaiting && login ? (
      <DeviceCode instance={instance} login={login} verificationUri={verificationUri} />
    ) : null

  function byKey(provider: NonNullable<typeof keyable>) {
    if (keyIgnored)
      return (
        <p className="text-[13px] leading-5 text-error">
          {t(
            'The runtime did not take the key. Update Nuphos on the computer it runs on, then try again.',
          )}
        </p>
      )
    if (keySent)
      return (
        <div className="flex items-center gap-3 text-[13px] text-secondary">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          {t('Verifying your sign-in…')}
        </div>
      )
    if (current === 'key' && onSignOut)
      return <RemoveKey name={instance.label} onRemove={() => onSignOut(false)} />

    return (
      <ApiKeyEntry
        provider={provider}
        {...(current === 'account'
          ? {
              note: t(
                'Using a key signs {name} out of its {account} account. Bots keep running on the key.',
                { name: instance.label, account },
              ),
            }
          : {})}
        onSubmit={async (key) => {
          await state.submitCode(key)
          setKeyFor(login?.attemptId ?? null)
        }}
      />
    )
  }

  function byAccount() {
    if (current !== 'key' || !onSignOut) return signIn

    return (
      <>
        <Note>
          {t(
            'The key is removed from the runtime first, then you approve on the {account} sign-in page.',
            { account },
          )}
        </Note>
        <Button size="sm" type="button" onClick={() => void onSignOut(true)}>
          {t('Continue with {account}', { account })}
        </Button>
      </>
    )
  }

  function again(next: SignInMethod) {
    setMethod(next)
    state.restart()
  }
  // A key the vendor turned down fails the sign-in; the way back is another key or the account.
  const rejected =
    failed && keySent && login && signsInWithApiKey(instance.provider)
      ? {
          title: t('Sign in with an API key'),
          body: (
            <KeyRejected
              provider={instance.provider}
              account={account}
              error={login.error}
              onRetry={again}
            />
          ),
        }
      : null

  const vault = keyable === 'claude-code' && onVault ? (instance.local ?? null) : null

  async function pickVault(token: Parameters<typeof api.boxUseVaultToken>[3]) {
    if (!vault || !onVault || !token || !(await state.cancel())) return
    try {
      await api.boxUseVaultToken(vault.deviceId, teamId, vault.instanceId, token)
    } catch (cause) {
      state.restart()
      throw cause
    }
    // The runtime's card then says which token it signs in with.
    await queryClient.invalidateQueries({
      queryKey: vaultTokensKey(vault.deviceId, vault.instanceId),
    })
    onVault()
  }

  // The API key's way in sits beside an account sign-in the CLI could take a key in place of.
  function withMethods() {
    if (!keyable || (login?.codeSubmitted && !keySent)) return signIn
    if (keySent) return byKey(keyable)

    return (
      <>
        {current && (
          <p className="flex gap-6 rounded-lg bg-state-selected px-3 py-2 text-[13px]">
            <span className="text-tertiary">{t('Signed in')}</span>
            <span className="text-main">
              {current === 'key' ? t('API key') : t('{account} account', { account })}
            </span>
          </p>
        )}
        {method === null ? (
          <MethodRows
            provider={keyable}
            account={account}
            vault={vault !== null}
            onChange={setMethod}
            {...(onOwnSignIn ? { onOwnSignIn } : {})}
          />
        ) : method === 'key' ? (
          byKey(keyable)
        ) : method === 'vault' && vault ? (
          <VaultTokenPicker
            teamId={teamId}
            deviceId={vault.deviceId}
            deviceLabel={vault.deviceLabel}
            {...(vault.instanceId ? { instanceId: vault.instanceId } : {})}
            {...(device ? { device } : {})}
            onUse={pickVault}
          />
        ) : (
          byAccount()
        )}
      </>
    )
  }

  return (
    <>
      <SetupSteps key={state.retry} instance={instance} state={state} failure={rejected}>
        {signIn && withMethods()}
      </SetupSteps>
      {error && login && !failed && <p className="text-xs text-error">{error}</p>}
      {onOwnSignIn && !signsInWithApiKey(instance.provider) && (
        <OtherWay
          text={t('Already signed in on this computer')}
          action={t("Use this computer's sign-in")}
          onClick={onOwnSignIn}
        />
      )}
      {onTerminal && (
        <OtherWay
          text={t('Signing in with a business or Google Cloud account? Use the CLI’s own wizard.')}
          action={t('Sign in in a terminal')}
          onClick={onTerminal}
        />
      )}
    </>
  )
}
