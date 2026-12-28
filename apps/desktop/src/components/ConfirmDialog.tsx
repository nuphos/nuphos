import { t } from '../i18n'

import { AppAlertDialog } from './ui/alert-dialog'

import type { ReactNode } from 'react'

type Props = {
  open: boolean
  title: string
  description: ReactNode
  confirmLabel?: string
  /** Until the person has done what the description asks, such as ticking a box in it. */
  confirmDisabled?: boolean
  cancelLabel?: string
  destructive?: boolean
  icon?: ReactNode
  onConfirm: () => void | Promise<void>
  onClose: () => void
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = t('Confirm'),
  confirmDisabled,
  cancelLabel = t('Cancel'),
  destructive,
  icon,
  onConfirm,
  onClose,
}: Props) {
  return (
    <AppAlertDialog
      open={open}
      title={title}
      description={description}
      confirmLabel={confirmLabel}
      confirmDisabled={confirmDisabled}
      cancelLabel={cancelLabel}
      destructive={destructive}
      icon={icon}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}
