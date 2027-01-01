import { Button } from '../../components/ui/button'
import { t } from '../../i18n'

/** Stands where the toolbar was on a dashboard that is now a Board, and read-only. */
export function ConvertedNotice({ onOpenBoard }: { onOpenBoard: () => void }) {
  return (
    <div className="flex min-h-[42px] flex-wrap items-center gap-2 border-b border-line-control/60 px-3 py-[5px]">
      <span className="grow text-[12.5px] text-secondary">
        {t('This dashboard is now a Board and is read-only.')}
      </span>
      <Button size="sm" type="button" onClick={onOpenBoard}>
        {t('Open board')}
      </Button>
    </div>
  )
}
