import { useEffect, useRef, useState } from 'react'

import { api } from '../../api'
import { toast } from '../../components/ui/toast'
import { RUNTIME_INSTANCES_CHANGED } from '../../hooks/useRuntimeInstances'
import { useStableCallback } from '../../hooks/useStableCallback'
import { t } from '../../i18n'

import { signsInWithApiKey } from './apiKeyProviders'
import { authorizeUrl, devicePage } from './runtimeLogin'

import type { SignInMethod } from './ApiKeyEntry'
import type { RuntimeInstance, RuntimeLoginStatus } from '../../types/runtime'

const activeStates = new Set(['starting', 'awaiting_authorization'])

/**
 * A team agent's sign-in, from waiting for it to answer to connected. Shared by Settings and
 * onboarding. Idle without an agent, for a flow that makes the agent first.
 */
export function useRuntimeLogin(
  teamId: string,
  instance: RuntimeInstance | null,
  onConnected: () => void,
  immediate = false,
  /** The runtime removed its API key, as asked; `restart` starts a new sign-in instead of ending. */
  onSignedOut?: (restart: () => void) => void,
  /** The sign-in method to show first, when the runtime is signed in with one. */
  initialMethod: SignInMethod | null = null,
) {
  const [login, setLogin] = useState<RuntimeLoginStatus | null>(null)
  // The chosen sign-in method; null shows the choice. The footer's Back returns to it.
  const [method, setMethod] = useState(initialMethod)
  const [error, setError] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const [closing, setClosing] = useState(false)
  const [reachable, setReachable] = useState(false)
  // Reuse the start request across StrictMode's effect replay: every start replaces the
  // agent's previous sign-in.
  const request = useRef<Promise<RuntimeLoginStatus> | null>(null)
  const complete = useStableCallback((signedOut: boolean) => {
    window.dispatchEvent(new Event(RUNTIME_INSTANCES_CHANGED))
    if (signedOut) onSignedOut?.(restart)
    else onConnected()
  })

  const id = instance?.id

  useEffect(() => {
    if (!id) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const receive = (status: RuntimeLoginStatus) => {
      if (stopped) return
      setLogin(status)
      setError(null)
      if (status.state === 'connected' || status.state === 'signed_out') {
        stopped = true
        complete(status.state === 'signed_out')
      } else if (activeStates.has(status.state)) timer = setTimeout(poll, 2_000)
    }
    const poll = () => {
      void api.atlasGetRuntimeLogin(teamId, id).then(receive, () => {
        if (stopped) return
        setError(t('Could not check sign-in status. Retrying…'))
        timer = setTimeout(poll, 3_000)
      })
    }

    const start = () => {
      setReachable(true)
      request.current ??= api.atlasStartRuntimeLogin(teamId, id)
      void request.current.then(receive, (cause: unknown) => {
        if (!stopped) {
          setError(t('Could not start sign-in. Please try again.'))
          toast.apiError(t('Could not start sign-in'), cause)
        }
      })
    }
    // A just-created agent is still starting; sign-in needs it to answer first. A paused Box is
    // woken by the same request.
    const whenReachable = () => {
      void api.atlasGetRuntimeInstanceStatus(teamId, id, true).then(
        (status) => {
          if (stopped) return
          if (status.online) start()
          else timer = setTimeout(whenReachable, 2_000)
        },
        () => {
          if (!stopped) timer = setTimeout(whenReachable, 3_000)
        },
      )
    }

    if (request.current || immediate) start()
    else whenReachable()

    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [teamId, id, retry, complete, immediate])

  /** Cancels an attempt still in progress. False when cancelling failed and the caller should stay. */
  async function cancel(): Promise<boolean> {
    if (closing) return false
    setClosing(true)
    try {
      // A start still in flight has an attempt too; it must not outlive the caller.
      const current = login ?? (await request.current?.catch(() => null))

      if (id && current && activeStates.has(current.state))
        await api.atlasCancelRuntimeLogin(teamId, id, current.attemptId)

      return true
    } catch (cause) {
      toast.apiError(t('Could not cancel sign-in'), cause)

      return false
    } finally {
      setClosing(false)
    }
  }
  function restart() {
    request.current = null
    setReachable(false)
    setLogin(null)
    setError(null)
    setRetry((value) => value + 1)
  }
  async function submitCode(code: string) {
    if (id && login)
      setLogin(await api.atlasSubmitRuntimeLoginCode(teamId, id, login.attemptId, code))
  }

  const awaiting = login?.state === 'awaiting_authorization'

  return {
    login,
    error,
    reachable,
    closing,
    retry,
    awaiting,
    authorizationUrl:
      awaiting && instance ? authorizeUrl(instance.provider, login.authorizationUrl) : undefined,
    verificationUri:
      awaiting && instance ? devicePage(instance.provider, login.verificationUri) : undefined,
    failed: login?.state === 'failed' || login?.state === 'cancelled' || (!login && Boolean(error)),
    ...methodChoice(instance, login, method, setMethod),
    cancel,
    restart,
    submitCode,
  }
}

/**
 * The way to an API key or a Vault token beside an account sign-in that waits, whose CLI can
 * take a key in its place, and Back to that choice while nothing was sent yet.
 */
export function methodChoice(
  instance: RuntimeInstance | null,
  login: RuntimeLoginStatus | null,
  method: SignInMethod | null,
  setMethod: (method: SignInMethod | null) => void,
) {
  const keyable =
    instance &&
    login?.state === 'awaiting_authorization' &&
    !login.step &&
    signsInWithApiKey(instance.provider)
      ? instance.provider
      : null

  return {
    keyable,
    method,
    setMethod,
    back: keyable && method !== null && !login?.codeSubmitted ? () => setMethod(null) : null,
  }
}

export type RuntimeLogin = ReturnType<typeof useRuntimeLogin>
