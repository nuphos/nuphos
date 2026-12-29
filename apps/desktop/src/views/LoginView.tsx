import { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { CodeInput, codeInputClasses } from '../components/CodeInput'
import { Button } from '../components/ui/button'
import { toast } from '../components/ui/toast'
import { useErrorShake } from '../hooks/useErrorShake'
import { useStableCallback } from '../hooks/useStableCallback'
import { useTextSwap } from '../hooks/useTextSwap'
import { useTheme } from '../hooks/useTheme'
import { t } from '../i18n'
import { CODE_LENGTH, completesCode, singleFlight } from '../lib/codeEntry'
import { signInEmailError } from '../lib/emailDomain'
import { mfaChallenge } from '../lib/stepUp'
import { cssDurationMs, prefersReducedMotion } from '../lib/motion'

import { LoginAccounts } from './LoginAccounts'
import { LoginApiEndpoint } from './LoginApiEndpoint'
import { LoginLanguageMenu } from './LoginLanguageMenu'
import { LoginMfaStep } from './LoginMfaStep'
import { LoginSocialButtons } from './LoginSocialButtons'

import type { AccountSummary, UserInfo } from '../types'

type Props = {
  onLogin: (user: UserInfo) => void
  /** Other accounts signed in on this computer, to continue as one. */
  accounts?: AccountSummary[]
  /** Why this screen is shown, e.g. an account that must sign in again. */
  notice?: string
  /** Signing in to one more account: back to the workspace without it. */
  onCancel?: () => void
  /** Switching from onboarding: plain sign-in, and the account in use continues as Cancel does. */
  switching?: boolean
}

const inputClasses = codeInputClasses

export function LoginView({ onLogin, accounts = [], notice, onCancel, switching }: Props) {
  const { resolved } = useTheme()
  const [step, setStep] = useState<'start' | 'code' | 'mfa'>('start')
  const [mfaToken, setMfaToken] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<'send' | 'verify' | null>(null)
  const { ref: emailRef, shake: shakeEmail } = useErrorShake<HTMLInputElement>()
  const {
    ref: codeRef,
    shake: shakeCode,
    clear: clearCodeError,
  } = useErrorShake<HTMLInputElement>()
  const { ref: sendLabelRef, text: sendLabelText } = useTextSwap<HTMLSpanElement>(
    busy === 'send' && step === 'start' ? t('Sending code…') : t('Continue with email'),
  )
  const { ref: verifyLabelRef, text: verifyLabelText } = useTextSwap<HTMLSpanElement>(
    busy === 'verify' ? t('Verifying…') : t('Verify code'),
  )
  const { ref: resendLabelRef, text: resendLabelText } = useTextSwap<HTMLSpanElement>(
    busy === 'send' && step === 'code' ? t('Sending…') : t('Resend code'),
  )
  const shownStep = useRef(step)
  // A different server may offer different providers.
  const [serverChanges, setServerChanges] = useState(0)

  // Both steps stay mounted for the slide, so focus the step's field once the
  // slide has settled instead of relying on autoFocus at mount.
  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    const field = step === 'code' ? codeRef : emailRef
    const timer = window.setTimeout(
      () => field.current?.focus(),
      prefersReducedMotion() ? 0 : cssDurationMs('--page-slide-dur', 250),
    )

    return () => window.clearTimeout(timer)
  }, [step, codeRef, emailRef])

  async function handleSendCode() {
    if (!email.trim() || busy) return
    const emailError = signInEmailError(email.trim())

    if (emailError) {
      shakeEmail()
      toast.error(t('Invalid email'), emailError)

      return
    }
    setBusy('send')
    try {
      await api.authEmailRequestCode(email.trim())
      setCode('')
      clearCodeError()
      setStep('code')
    } catch (e) {
      toast.apiError(t('Failed to send code'), e, {
        fallback: t('Check your internet connection and try again.'),
      })
    } finally {
      setBusy(null)
    }
  }

  async function handleVerifyCode(value: string) {
    if (value.length !== CODE_LENGTH || busy) return
    setBusy('verify')
    try {
      const user = await api.authEmailVerifyCode(email.trim(), value)

      onLogin(user)
    } catch (e) {
      setBusy(null)
      if (askForMfa(e)) return
      toast.apiError(t('Sign-in failed'), e, {
        fallback: t('Check your internet connection and try again.'),
      })
      shakeCode()
      codeRef.current?.select()
    }
  }

  /** Moves on to the authenticator code when the sign-in needs one. */
  function askForMfa(e: unknown): boolean {
    const token = mfaChallenge(e)

    if (!token) return false
    setMfaToken(token)
    setStep('mfa')

    return true
  }

  // One verify at a time: the auto-submit and an Enter or click right after it send one request.
  const verifyLatest = useStableCallback(handleVerifyCode)
  const [verifyCode] = useState(() => singleFlight(verifyLatest))

  // The sixth digit (typed, pasted or autofilled) submits; Verify stays for a retry.
  function enterCode(next: string) {
    clearCodeError()
    setCode(next)
    if (completesCode(code, next)) void verifyCode(next)
  }

  // Named for why the screen is shown: an account to sign in to again comes first. A first
  // sign-in has no title; the logo above already says Nuphos.
  let title: string | null = null

  if (notice) title = t('Sign in again')
  else if (onCancel && !switching) title = t('Add an account')

  const lockup = <img className="block h-10" src={`/nuphos-lockup-${resolved}.png`} alt="Nuphos" />

  const [codeBefore, codeAfter] = t('Enter the 6-digit code sent to {email}').split('{email}')

  return (
    <div className="titlebar-drag h-full flex flex-col login-surface">
      <div className="window-titlebar-row flex-shrink-0 flex items-center justify-end pl-3 pr-[calc(var(--caption-reserve)+0.75rem)]">
        <LoginLanguageMenu />
      </div>
      {/* Scrolls, so a long account list never pushes the form out of reach. */}
      <div className="flex-1 min-h-0 overflow-y-auto flex items-start justify-center px-8 pt-[18vh] pb-8">
        <div className="w-full max-w-[360px] flex flex-col items-start text-left">
          {/* Without a title the lockup is the page heading, so screen readers still find one. */}
          {title ? <div className="mb-5">{lockup}</div> : <h1 className="mb-1.5">{lockup}</h1>}
          {title && <h1 className="text-[20px] font-semibold text-main mb-1.5">{title}</h1>}
          <p className="text-[13.5px] text-secondary leading-relaxed mb-8">
            {notice ??
              (onCancel && !switching
                ? t('You stay signed in to the others, and can switch back any time.')
                : t('The open source Grok Bot alternative'))}
          </p>
          {step === 'start' && (
            <LoginAccounts accounts={accounts} onContinue={switching ? onCancel : undefined} />
          )}

          <div
            className="t-page-slide t-wizard-slide w-full"
            data-page={{ start: 1, code: 2, mfa: 3 }[step]}
          >
            <section className="t-page" data-page-id="1" inert={step !== 'start'}>
              <LoginSocialButtons
                key={serverChanges}
                onLogin={onLogin}
                onMfaRequired={(e) => askForMfa(e)}
              />

              <form
                className="w-full flex flex-col gap-2.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleSendCode()
                }}
              >
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  ref={emailRef}
                  className={inputClasses}
                />
                <p className="text-[12px] leading-relaxed text-tertiary">
                  {t('Personal and work emails are welcome.')}
                </p>
                <Button
                  type="submit"
                  variant="secondary"
                  size="lg"
                  disabled={!email.trim() || busy !== null}
                  className="w-full titlebar-no-drag"
                >
                  <span ref={sendLabelRef} className="t-text-swap">
                    {sendLabelText}
                  </span>
                </Button>
              </form>
              <LoginApiEndpoint
                inputClassName={inputClasses}
                onChange={() => setServerChanges((n) => n + 1)}
              />
            </section>
            <section className="t-page" data-page-id="2" inert={step !== 'code'}>
              <form
                className="w-full flex flex-col gap-2.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  void verifyCode(code)
                }}
              >
                <p className="text-[13.5px] text-secondary leading-relaxed">
                  {codeBefore}
                  <span className="text-main font-medium">{email.trim()}</span>
                  {codeAfter}
                </p>
                <CodeInput value={code} inputRef={codeRef} onChange={enterCode} />
                <Button
                  type="submit"
                  size="lg"
                  disabled={code.length !== CODE_LENGTH || busy !== null}
                  className="w-full titlebar-no-drag"
                >
                  <span ref={verifyLabelRef} className="t-text-swap">
                    {verifyLabelText}
                  </span>
                </Button>
                <div className="flex items-center justify-between mt-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setStep('start')}
                    className="titlebar-no-drag"
                  >
                    {t('Use a different email')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void handleSendCode()}
                    className="titlebar-no-drag"
                  >
                    <span ref={resendLabelRef} className="t-text-swap">
                      {resendLabelText}
                    </span>
                  </Button>
                </div>
              </form>
            </section>
            <section className="t-page" data-page-id="3" inert={step !== 'mfa'}>
              {step === 'mfa' && mfaToken && (
                <LoginMfaStep
                  mfaToken={mfaToken}
                  onLogin={onLogin}
                  onBack={() => setStep('start')}
                />
              )}
            </section>
          </div>
          {onCancel && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCancel}
              className="mt-4 titlebar-no-drag"
            >
              {t('Cancel')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
