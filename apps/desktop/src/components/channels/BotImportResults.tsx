import { t } from '../../i18n'
import { Button } from '../ui/button'

import type { BotImportPreview } from '../../api/bot-import-types'

export function BotImportResults({
  preview,
  keys,
  busy,
  onRefresh,
  onRetry,
  onOpen,
  onDone,
}: {
  preview: BotImportPreview
  keys: { bot: string[]; chat: string[] }
  busy: boolean
  onRefresh: () => void
  onRetry: () => void
  onOpen: (id: string) => void
  onDone: () => void
}) {
  return (
    <>
      <h3 className="font-medium">{t('Import results')}</h3>
      {preview.running && (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-secondary">
            {t('Import is still running. Refresh to see the latest results.')}
          </p>
          <Button variant="secondary" disabled={busy} onClick={() => onRefresh()}>
            {t('Refresh import status')}
          </Button>
        </div>
      )}
      <div className="max-h-[50vh] space-y-3 overflow-y-auto">
        {preview.items
          .filter((item) => keys[item.kind].includes(item.key))
          .map((item) => (
            <section
              key={`${item.kind}:${item.key}`}
              className="space-y-1 rounded-lg border border-line-control p-3"
            >
              <p className="font-medium">
                {
                  preview.manifest[item.kind === 'bot' ? 'bots' : 'chats'].find(
                    (setup) => setup.key === item.key,
                  )?.name
                }{' '}
                · {item.state === 'applied' ? t('Created') : t('Needs attention')}
              </p>
              {item.error && <p className="text-status-danger">{item.error}</p>}
              {item.warnings.map((warning, index) => (
                <p className="text-secondary" key={index}>
                  {warning}
                </p>
              ))}
              {item.state === 'applied' && (
                <Button
                  variant="ghost"
                  onClick={() => onOpen(item.privateChatId ?? item.sessionId)}
                >
                  {t('Open')}
                </Button>
              )}
            </section>
          ))}
      </div>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={busy || preview.running} onClick={onRetry}>
          {t('Retry incomplete items')}
        </Button>
        <Button onClick={onDone}>{t('Done')}</Button>
      </div>
    </>
  )
}
