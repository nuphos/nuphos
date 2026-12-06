import { t } from '../../i18n'
import { Button } from '../ui/button'

import type { ReactNode } from 'react'

function Step({ title, action, children }: { title: string; action: ReactNode; children: string }) {
  return (
    <section className="flex items-center gap-4 rounded-lg border border-line-control p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="font-medium">{title}</h3>
        <p className="text-secondary">{children}</p>
      </div>
      {action}
    </section>
  )
}

export function BotImportGuide({
  busy,
  blocked,
  runtime,
  server,
  onSave,
  onChoose,
}: {
  busy: boolean
  blocked: boolean
  runtime: ReactNode
  server: string
  onSave: () => void
  onChoose: () => void
}) {
  return (
    <>
      <Step
        title={t('1. Prepare an export in Grok Bot')}
        action={
          <Button variant="secondary" disabled={busy} onClick={onSave}>
            {t('Save skill')}
          </Button>
        }
      >
        {t(
          'Save this skill, add it to a temporary helper in Grok Bot, then ask it to prepare a Nuphos Bot bundle. Choose which Bots, chats and files to include. You will reconnect accounts in Nuphos.',
        )}
      </Step>
      <Step
        title={t('2. Choose the ZIP')}
        action={
          <Button disabled={busy || blocked} onClick={onChoose}>
            {busy ? t('Reading export…') : t('Choose ZIP…')}
          </Button>
        }
      >
        {t('Pick the ZIP from Grok Bot. You review everything before anything is created.')}
      </Step>
      {runtime}
      <p className="text-xs text-tertiary">
        {t('Uploads go to {server}.', { server })}{' '}
        {t(
          'The preview expires after 30 minutes. Existing sign-ins, connector access and full chat history are not transferred.',
        )}
      </p>
    </>
  )
}
