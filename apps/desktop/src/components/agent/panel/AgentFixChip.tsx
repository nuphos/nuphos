import clsx from 'clsx'
import { Loader2 } from 'lucide-react'

import { t } from '../../../i18n'

import { CHIP_GIVES_WAY, agentFixLabel } from './agentRowFix'

import type { AgentFix } from './agentRowFix'
import type { PickerFixes } from './usePickerFixes'

const CHIP = clsx(
  CHIP_GIVES_WAY,
  'inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-px text-[10.5px] font-medium normal-case leading-4 tracking-normal',
)

/** The fix as a button chip in a picker row. */
export function AgentFixChip({ fix, fixes }: { fix: AgentFix; fixes: PickerFixes }) {
  // Who to ask is said in the row's subtitle, where a long name can truncate.
  const ask = fix.kind === 'ask'
  const label = ask ? fixes.canAsk(fix) && t('Ask to sign in') : agentFixLabel(fix)

  if (!label) return null
  if (fixes.busy(fix) && !ask)
    return (
      <span
        className={clsx(CHIP, 'border-warning/30 bg-warning/10 text-warning')}
        role="status"
        title={t('Checking…')}
      >
        <Loader2
          aria-hidden
          className="h-2.5 w-2.5 shrink-0 animate-spin motion-reduce:animate-none"
        />
        <span className="truncate">{t('Checking…')}</span>
      </span>
    )

  return (
    <button
      type="button"
      title={label}
      className={clsx(
        CHIP,
        'cursor-pointer border-warning/40 bg-warning/10 text-warning transition-colors hover:bg-warning/20',
      )}
      // Inside a menu item: the fix neither picks this agent nor lets the item act on its own.
      onPointerDown={(event) => event.stopPropagation()}
      disabled={fixes.busy(fix)}
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        fixes.run(fix)
      }}
    >
      <span className="truncate">{label}</span>
    </button>
  )
}
