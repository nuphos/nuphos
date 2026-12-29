import { t } from '../../i18n'
import { Button } from '../ui/button'

import { SetupAvatar } from './BotImportSetupReview'

import type { BotImportPreview } from '../../api/bot-import-types'

export function BotImportResults({
  preview,
  keys,
  busy,
  onRefresh,
  onOpen,
}: {
  preview: BotImportPreview
  keys: { bot: string[]; chat: string[] }
  busy: boolean
  onRefresh: () => void
  onOpen: (id: string) => void
}) {
  const items = preview.items.filter((item) => keys[item.kind].includes(item.key))
  const created = items.filter((item) => item.state === 'applied').length

  return (
    <>
      {preview.running ? (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-secondary">{t('Still importing…')}</p>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onRefresh}>
            {t('Refresh')}
          </Button>
        </div>
      ) : (
        <p className="text-secondary">
          {t('{created} of {total} imported', { created, total: items.length })}
        </p>
      )}
      <div className="divide-y divide-line-control">
        {items.map((item) => (
          <section key={`${item.kind}:${item.key}`} className="flex items-center gap-3 py-2">
            <SetupAvatar preview={preview} item={item} />
            <div className="min-w-0 flex-1 break-words">
              <p className="font-medium">
                {
                  preview.manifest[item.kind === 'bot' ? 'bots' : 'chats'].find(
                    (setup) => setup.key === item.key,
                  )?.name
                }
              </p>
              {item.error && <p className="text-xs text-status-danger">{item.error}</p>}
              {item.warnings.map((warning, index) => (
                <p className="text-xs text-secondary" key={index}>
                  {warning}
                </p>
              ))}
            </div>
            {item.state === 'applied' ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onOpen(item.privateChatId ?? item.sessionId)}
              >
                {t('Open')}
              </Button>
            ) : (
              !preview.running && (
                <span className="text-xs text-status-danger">{t('Needs attention')}</span>
              )
            )}
          </section>
        ))}
      </div>
    </>
  )
}
