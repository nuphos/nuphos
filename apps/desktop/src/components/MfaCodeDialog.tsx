import { useEffect, useState } from 'react'

import { api } from '../api'
import { t } from '../i18n'
import { onStepUp } from '../lib/stepUp'

import { MfaCodeForm } from './MfaCodeForm'
import { Modal } from './Modal'

import type { ComponentProps, ReactNode } from 'react'

/** A dialog that asks for an authenticator or recovery code before an action. */
export function MfaCodeDialog({
  open,
  title,
  description,
  submitLabel,
  onSubmit,
  onPasskey,
  onClose,
  layer,
}: {
  open: boolean
  title: string
  description: ReactNode
  submitLabel: string
  /** Throws when the code is refused, which keeps the dialog open. */
  onSubmit: (code: string) => Promise<void>
  onPasskey?: () => Promise<void>
  onClose: () => void
  layer?: ComponentProps<typeof Modal>['layer']
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      appearance="prompt"
      width={400}
      // A stray click must not drop a code that is being checked.
      closeOnBackdrop={false}
      layer={layer}
    >
      {open && (
        <div className="titlebar-no-drag px-5 pt-1 pb-5">
          <MfaCodeForm submitLabel={submitLabel} onSubmit={onSubmit} onPasskey={onPasskey} />
        </div>
      )}
    </Modal>
  )
}

/**
 * Answers step-up requests from any API call (lib/stepUp.ts): asks for a code,
 * confirms it with the backend, and lets the call run again. Mounted once.
 */
export function StepUpPrompt() {
  const [resolve, setResolve] = useState<((ok: boolean) => void) | null>(null)

  useEffect(() => {
    onStepUp(() => new Promise<boolean>((done) => setResolve(() => done)))

    return () => onStepUp(null)
  }, [])

  function finish(ok: boolean) {
    resolve?.(ok)
    setResolve(null)
  }

  return (
    <MfaCodeDialog
      open={resolve !== null}
      // Any action can ask for a code, including one confirmed in a dialog that
      // stays open until the action settles (#5817): this goes above them all.
      layer="stepUp"
      title={t('Confirm it’s you')}
      description={t('Enter a code from your authenticator app to continue.')}
      submitLabel={t('Continue')}
      onSubmit={async (code) => {
        await api.atlasReauthMfa(code)
        finish(true)
      }}
      onPasskey={async () => {
        await api.atlasReauthWithPasskey()
        finish(true)
      }}
      onClose={() => finish(false)}
    />
  )
}
