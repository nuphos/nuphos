import { t } from '../../i18n'
import { Button } from '../ui/button'

export function BotImportGuide({ busy, onSave }: { busy: boolean; onSave: () => void }) {
  return (
    <div className="divide-y divide-line-control">
      <section className="flex items-center gap-4 pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium">{t('Export from Grok Bot')}</h3>
          <p className="text-secondary">
            {t('Add this skill to a helper in Grok Bot and ask it for a Nuphos Bot bundle.')}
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
