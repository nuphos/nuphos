import { useEffect, useRef, useState } from 'react'

import { Modal } from '../../components/Modal'
import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { useThisComputer } from '../../hooks/useThisComputer'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import { ownCliProvider } from './agentPresentation'
import { AntigravityTerminal } from './AntigravityTerminal'
import { RuntimeLoginBody } from './RuntimeLoginBody'
import { useRuntimeLogin } from './useRuntimeLogin'

import type { SignInMethod } from './ApiKeyEntry'
import type { RuntimeLogin } from './useRuntimeLogin'
import type { RuntimeInstance } from '../../types/runtime'

/** A sign-in's footer actions, for this dialog and for a flow that signs in as a step. */
export function RuntimeLoginActions({
  state,
  onClose,
}: {
  state: RuntimeLogin
  onClose: () => void
}) {
  return (
    <div className="flex gap-2 px-5 py-3">
      {state.back && (
        <Button size="sm" variant="secondary" onClick={state.back}>
          {t('Back')}
        </Button>
      )}
      <span className="flex-1" />
      <Button size="sm" variant="secondary" disabled={state.closing} onClick={onClose}>
        {state.failed || !state.login ? t('Close') : t('Cancel sign-in')}
      </Button>
      {state.failed && (
        <Button size="sm" type="button" onClick={state.restart}>
          {t('Try again')}
        </Button>
      )}
    </div>
  )
}

export function RuntimeLoginDialog({
  teamId,
  instance,
  immediate,
  apiKey,
  signedIn,
  onClose,
}: {
  teamId: string
  instance: RuntimeInstance
  /** Start sign-in right away; the backend waits for an agent that is still starting. */
  immediate?: boolean
  /** It is signed in with an API key now, which can be removed from here. */
  apiKey?: boolean
  /** It is signed in now, with its account unless `apiKey`. */
  signedIn?: boolean
  /** `connected` is true when the sign-in succeeded. */
  onClose: (connected: boolean) => void
}) {
  const account = agentProvider(instance.provider).account
  // Antigravity on this computer also signs in with the CLI's own wizard, in a terminal here.
  const own = ownCliProvider(instance, useThisComputer())
  const [terminal, setTerminal] = useState(false)
  const [current, setCurrent] = useState<SignInMethod | undefined>(() => {
    if (apiKey) return 'key'

    return signedIn ? 'account' : undefined
  })
  // Switching from a key to the account signs out first, then starts the account sign-in.
  const switching = useRef(false)
  const state = useRuntimeLogin(
    teamId,
    instance,
    () => {
      // An API key is not checked until a turn runs, so this names no sign-in method.
      toast.success(t('{name} is now signed in.', { name: instance.label }))
      onClose(true)
    },
    immediate,
    (restart) => {
      if (switching.current) {
        switching.current = false
        setCurrent(undefined)
        restart()

        return
      }
      toast.success(t('API key removed'), instance.label)
      onClose(false)
    },
    current ?? null,
  )
  // Focus starts in the sign-in, not on the page behind it (or the step before it).
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => body.current?.focus(), [])

  async function openTerminal() {
    if (await state.cancel()) setTerminal(true)
  }

  async function close() {
    if (await state.cancel()) onClose(false)
  }

  return (
    <Modal
      open
      onClose={() => void close()}
      title={t('Sign in with {account}', { account })}
      description={instance.label}
      closeOnBackdrop={false}
      footer={
        terminal ? undefined : <RuntimeLoginActions state={state} onClose={() => void close()} />
      }
    >
      {terminal ? (
        <AntigravityTerminal
          instance={instance}
          state={state}
          onBack={() => setTerminal(false)}
          onSignedIn={() => {
            toast.success(t('{name} is now signed in.', { name: instance.label }))
            onClose(true)
          }}
        />
      ) : (
        <div
          ref={body}
          tabIndex={-1}
          className="space-y-5 p-5 outline-none"
          role="status"
          aria-live="polite"
        >
          <RuntimeLoginBody
            teamId={teamId}
            instance={instance}
            state={state}
            {...(current ? { current } : {})}
            onVault={() => {
              toast.success(t('{name} is now signed in.', { name: instance.label }))
              onClose(true)
            }}
            {...(own === 'antigravity' ? { onTerminal: () => void openTerminal() } : {})}
            onSignOut={async (next) => {
              switching.current = next
              try {
                await state.submitCode('sign-out')
              } catch (cause) {
                switching.current = false
                toast.apiError(t('Could not remove the API key'), cause)
              }
            }}
          />
        </div>
      )}
    </Modal>
  )
}
