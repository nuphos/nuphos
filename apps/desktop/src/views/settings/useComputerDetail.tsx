import { useState } from 'react'

import { t } from '../../i18n'

import { ComputerDetailDialog } from './ComputerDetailDialog'

import type { ComponentProps } from 'react'

type Props = Omit<ComponentProps<typeof ComputerDetailDialog>, 'onClose' | 'onSelect'> & {
  onSelect: (runtimeId: string) => void
}

/** The button and the dialog it opens, for a computer's row. */
export function useComputerDetail({ onSelect, ...props }: Props) {
  const [open, setOpen] = useState(false)

  return {
    button: (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="h-6 shrink-0 rounded-md px-1.5 text-[12px] text-tertiary outline-none hover:bg-state-hover hover:text-main focus-visible:ring-1 focus-visible:ring-line-focus"
      >
        {t('Details')}
      </button>
    ),
    dialog: open && (
      <ComputerDetailDialog
        {...props}
        onSelect={(runtimeId) => {
          setOpen(false)
          onSelect(runtimeId)
        }}
        onClose={() => setOpen(false)}
      />
    ),
  }
}
