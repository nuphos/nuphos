import { ConfirmDialog } from '../../ConfirmDialog'
import { SharedComputerLearnMore } from '../../SharedComputerLearnMore'

import type { RuntimeControl } from './RuntimeSelector'

/** Asks before a move to another runtime. Render it once for each shared control. */
export function RuntimeMoveConfirm({ confirm }: { confirm: RuntimeControl['confirm'] }) {
  if (!confirm) return null

  return (
    <ConfirmDialog
      open
      title={confirm.title}
      description={
        <>
          {confirm.description} {confirm.sharedComputerDocs && <SharedComputerLearnMore />}
        </>
      }
      confirmLabel={confirm.confirmLabel}
      onConfirm={confirm.onConfirm}
      onClose={confirm.onCancel}
    />
  )
}
