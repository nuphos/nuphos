import { ConfirmDialog } from '../../components/ConfirmDialog'
import { t } from '../../i18n'

import type { useComputerSoftware } from './useComputerSoftware'
import type { useComputerUpdate } from './useComputerUpdate'

/**
 * The card's update mark, which opens what the computer runs, and the confirmation of the
 * update of Nuphos itself. Nothing when neither Nuphos nor an agent CLI has an update.
 */
export function BoxHostUpdate({
  label,
  host: { version, confirm },
  software,
  busy,
  onUpdate,
}: {
  label: string
  host: ReturnType<typeof useComputerUpdate>
  software: ReturnType<typeof useComputerSoftware>
  busy: boolean
  /** Resolves once the update has started; the confirmation shows it working until then. */
  onUpdate: () => Promise<void>
}) {
  if (version === undefined && !software.outdated) return null

  return (
    <>
      <button
        type="button"
        title={version ? t('v{version} is available', { version }) : undefined}
        className="ml-auto shrink-0 rounded border border-action-primary/30 px-1.5 text-[10px] text-secondary hover:bg-state-selected"
        disabled={busy}
        onClick={software.open}
      >
        {software.updating ? t('Updating…') : t('Update available')}
      </button>
      {version !== undefined && (
        <ConfirmDialog
          open={software.confirmingHost}
          {...confirm(version, label)}
          onConfirm={onUpdate}
          onClose={() => software.setConfirmingHost(false)}
        />
      )}
    </>
  )
}
