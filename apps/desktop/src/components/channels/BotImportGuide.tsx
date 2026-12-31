import { t } from '../../i18n'
import { Button } from '../ui/button'

import type { BotImportSource } from '../../api/bot-import-types'

export function BotImportGuide({
  source,
  busy,
  onSave,
}: {
  source: BotImportSource
  busy: boolean
  onSave: () => void
}) {
  const orca = source === 'orca'

  return (
    <div className="divide-y divide-line-control">
      <section className="flex items-center gap-4 pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">
            {orca ? t('Export from Orca') : t('Export from Grok Bot')}
          </h3>
          <p className="text-secondary">
            {orca
              ? t('Run this skill in Orca and ask it for a Nuphos Bot bundle.')
              : t('Add this skill to a helper in Grok Bot and ask it for a Nuphos Bot bundle.')}
          </p>
        </div>
        <Button variant="secondary" disabled={busy} onClick={onSave}>
          {t('Save skill')}
        </Button>
      </section>
      <section className="pt-3">
        <h3 className="font-medium">{t('Choose the ZIP')}</h3>
        <p className="text-secondary">{t('Nothing is created until you review it.')}</p>
      </section>
    </div>
  )
}

export function BotImportUploadNote({
  source,
  server,
}: {
  source: BotImportSource
  server: string
}) {
  return (
    <p className="text-xs text-tertiary">
      {source === 'orca'
        ? `${t('Uploads to {server}. The preview expires after 30 minutes.', { server })} ${t(
            'Only Bot settings are imported — not chat history, native to-dos, run history or sign-ins.',
          )}`
        : t(
            "Uploads to {server}. The preview expires after 30 minutes. Sign-ins, connector access and full chat history don't transfer.",
            { server },
          )}
    </p>
  )
}
