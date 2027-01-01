import { t } from '../../i18n'
import { Modal } from '../Modal'

import type { BotImportSource } from '../../api/bot-import-types'

/** "Import from another app": which app the Bots come from. */
export function BotImportSourcePicker({
  onPick,
  onClose,
}: {
  onPick: (source: BotImportSource) => void
  onClose: () => void
}) {
  const sources: { source: BotImportSource; name: string; hint: string }[] = [
    { source: 'grok-bot', name: 'Grok Bot', hint: t('Export from Grok Bot, then choose the ZIP.') },
    { source: 'orca', name: 'Orca', hint: t('Export from Orca, then choose the ZIP.') },
  ]

  return (
    <Modal open title={t('Import from another app')} width={560} onClose={onClose}>
      <div className="space-y-3 p-5 text-sm text-primary">
        {sources.map(({ source, name, hint }) => (
          <button
            key={source}
            type="button"
            onClick={() => onPick(source)}
            className="flex w-full flex-col gap-0.5 rounded-xl border border-line-control p-3 text-left hover:bg-[var(--sidebar-overlay-hover)]"
          >
            <span className="font-medium">{name}</span>
            <span className="text-secondary">{hint}</span>
          </button>
        ))}
      </div>
    </Modal>
  )
}
