import clsx from 'clsx'
import { Check, Copy, ExternalLink, Loader2 } from 'lucide-react'
import { useState } from 'react'

import { Button } from '../../components/ui/button'
import { toast } from '../../components/ui/toast'
import { t } from '../../i18n'
import { agentProvider } from '../../types/runtime'

import type { RuntimeInstance, RuntimeLoginStatus } from '../../types/runtime'

export function DeviceCode({
  instance,
  login,
  verificationUri,
}: {
  instance: RuntimeInstance
  login: RuntimeLoginStatus
  verificationUri: string | undefined
}) {
  const [copied, setCopied] = useState(false)
  const account = agentProvider(instance.provider).account
  const code = login.userCode ?? ''

  return (
    <>
      <p className="text-[13px] leading-5 text-secondary">
        {t('Enter this one-time code on the {account} sign-in page.', { account })}
      </p>
      <div className="flex items-center justify-between gap-4">
        <code
          className="flex min-w-0 flex-1 gap-1.5 font-mono text-lg font-semibold text-main"
          aria-label={code}
        >
          {Array.from(code, (char) => char).map((char, index) => (
            <span
              key={index}
              aria-hidden
              className={
                char === '-'
                  ? 'flex w-3 shrink-0 items-center justify-center text-tertiary'
                  : // Codes vary in length: the cells narrow so Copy always fits beside them.
                    'flex h-10 min-w-0 max-w-8 flex-1 items-center justify-center rounded-md border border-line-control bg-state-selected'
              }
            >
              {char === '-' ? '–' : char}
            </span>
          ))}
        </code>
        <button
          type="button"
          aria-label={t('Copy sign-in code')}
          onClick={() => {
            void navigator.clipboard.writeText(code).then(
              () => setCopied(true),
              () => toast.error(t('Could not copy code')),
            )
          }}
          className="flex shrink-0 items-center gap-1.5 text-xs text-secondary hover:text-main"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {/* Both labels hold the width, so the cells stay put when it changes. */}
          <span className="grid text-left">
            <span className={clsx('col-start-1 row-start-1', copied && 'invisible')}>
              {t('Copy')}
            </span>
            <span className={clsx('col-start-1 row-start-1', !copied && 'invisible')}>
              {t('Copied')}
            </span>
          </span>
        </button>
      </div>
      <div className="flex items-center gap-3">
        {verificationUri && (
          <Button
            size="sm"
            nativeButton={false}
            render={<a href={verificationUri} target="_blank" rel="noopener noreferrer" />}
          >
            {t('Open {account}', { account })} <ExternalLink className="h-3.5 w-3.5" />
          </Button>
        )}
        <span className="flex items-center gap-2 text-[13px] text-secondary">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
          {t('Waiting for approval…')}
        </span>
      </div>
      <p className="text-xs leading-5 text-tertiary">
        {t('Keep this window open; leaving it cancels sign-in.')}
      </p>
    </>
  )
}
