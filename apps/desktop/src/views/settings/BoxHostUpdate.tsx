import { ConfirmDialog } from '../../components/ConfirmDialog'
import { t } from '../../i18n'

/** The card's "Update available" mark and the confirmation it and the menu's Update open. */
export function BoxHostUpdate({
  confirm,
  version,
  busy,
  confirming,
  onConfirmingChange,
  onUpdate,
  button = false,
}: {
  confirm: { title: string; confirmLabel: string; description: string }
  version: string
  busy: boolean
  confirming: boolean
  onConfirmingChange: (open: boolean) => void
  /** Resolves once the update has started; the confirmation shows it working until then. */
  onUpdate: () => Promise<void>
  /** A full "Update to vX" button, for the room a dialog has, instead of the card's small mark. */
  button?: boolean
}) {
  return (
    <>
      <button
        type="button"
        title={version ? t('v{version} is available', { version }) : undefined}
        className={
          button
            ? 'shrink-0 rounded-md border border-line-control px-2.5 py-1 text-[12px] font-medium text-main hover:bg-state-hover'
            : 'ml-auto shrink-0 rounded border border-action-primary/30 px-1.5 text-[10px] text-secondary hover:bg-state-selected'
        }
        disabled={busy}
        onClick={() => onConfirmingChange(true)}
      >
        {button && version ? t('Update to v{version}', { version }) : t('Update available')}
      </button>
      <ConfirmDialog
        open={confirming}
        {...confirm}
        onConfirm={onUpdate}
        onClose={() => onConfirmingChange(false)}
      />
    </>
  )
}
