import { t } from '../../i18n'
import { Switch } from '../ui/Switch'

import type { BotImportPreview } from '../../api/bot-import-types'

/** What becomes of the imported schedules. The server starts them only from a Grok Bot export. */
export function BotImportScheduleChoice({
  application,
  enabled,
  disabled,
  onChange,
}: {
  application: BotImportPreview['manifest']['source']['application']
  enabled: boolean
  disabled: boolean
  onChange: (enabled: boolean) => void
}) {
  if (application === 'orca')
    return (
      <p className="text-xs text-secondary">
        {t(
          'All schedules are created disabled. Before you turn them on here, turn off the matching automations in Orca, or they run twice.',
        )}
      </p>
    )
  if (application !== 'grok-bot') return null

  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{t('Turn on schedules')}</p>
        <p className="text-xs text-secondary">
          {t('Active schedules run on their own. Off: all are created disabled.')}
        </p>
      </div>
      <Switch
        checked={enabled}
        onChange={onChange}
        disabled={disabled}
        label={t('Turn on schedules')}
      />
    </div>
  )
}
