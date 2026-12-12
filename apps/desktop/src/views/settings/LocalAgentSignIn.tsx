import { useEffect, useState } from 'react'

import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { useStableCallback } from '../../hooks/useStableCallback'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { ApiKeyEntry, MethodSwitch } from './ApiKeyEntry'
import { useLocalAgentLogin } from './useLocalAgentLogin'

import type { SignInMethod } from './ApiKeyEntry'

const provider = 'codex'

/**
 * This computer's own Codex, signed in with its CLI from settings, the agent selector and
 * conversation recovery. Every other agent uses the runtime sign-in (RuntimeLoginDialog).
 */
export function LocalAgentSignIn({
  label,
  initiallyOpen = false,
  onClosed,
}: {
  label?: string
  initiallyOpen?: boolean
  onClosed?: (connected: boolean) => void
}) {
  const [open, setOpen] = useState(initiallyOpen)
  const [method, setMethod] = useState<SignInMethod>('account')
  const { name, login, busy, retry, connected, start, applyApiKey, cancel, resume } =
    useLocalAgentLogin(provider, open)

  const closeFromEscape = useStableCallback(close)

  useEffect(() => {
    if (!open) return
    // Consume Escape before a surrounding Modal's document listener.
    // Keep the parent mounted even while cancellation waits for the main process.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      void closeFromEscape()
    }

    document.addEventListener('keydown', onKey, true)

    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, closeFromEscape])

  async function close() {
    if (!(await cancel())) return
    setOpen(false)
    setMethod('account')
    onClosed?.(connected)
  }

  return (
    <>
      {!initiallyOpen && (
        <Button
          size="sm"
          onClick={() => {
            resume()
            setOpen(true)
          }}
        >
          {label ?? t('Sign in with {name}', { name })}
        </Button>
      )}
      {open && (
        <Modal
          open
          title={t('Connect {name} on this computer', { name })}
          onClose={() => void close()}
          closeOnBackdrop={false}
        >
          <div className="space-y-4 p-5" role="status" aria-live="polite">
            {!connected && !busy && (
              <MethodSwitch
                account={agentProvider(provider).account}
                value={method}
                onChange={setMethod}
              />
            )}
            {method === 'key' && !connected && !busy ? (
              <ApiKeyEntry
                provider={provider}
                onSubmit={async (key) => {
                  await applyApiKey(key)
                  setMethod('account')
                }}
              />
            ) : (
              <>
                <p className="text-[13px] text-secondary">
                  {connected
                    ? t('{name} is connected. Your local runtime is ready.', { name })
                    : login?.state === 'checking'
                      ? t('Verifying your sign-in…')
                      : busy
                        ? t('Finish signing in in your browser. This updates on its own.')
                        : retry
                          ? t('Sign-in did not finish. Try again.')
                          : t(
                              'Sign in with ChatGPT using the one-time code. Device-code login must be enabled in ChatGPT security settings. This updates your terminal Codex login and restarts your local Codex runtime.',
                            )}
                </p>
                {busy && login?.userCode && (
                  <div className="space-y-2">
                    <p className="text-sm text-secondary">
                      {t('Enter this one-time code on the sign-in page:')}
                    </p>
                    <code className="block select-all text-xl font-semibold">{login.userCode}</code>
                  </div>
                )}
                {busy && login?.url && (
                  <a
                    href={login.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block text-[13px] text-secondary underline"
                  >
                    {t('Open the sign-in page')}
                  </a>
                )}
                <div className="flex gap-2">
                  {connected ? (
                    <Button size="sm" onClick={() => void close()}>
                      {t('Done')}
                    </Button>
                  ) : busy ? (
                    <Button size="sm" variant="ghost" onClick={() => void close()}>
                      {t('Cancel sign-in')}
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" onClick={() => void start()}>
                        {retry ? t('Try again') : t('Sign in with {name}', { name })}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void close()}>
                        {t('Cancel')}
                      </Button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  )
}
